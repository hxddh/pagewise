# Model configuration (44.0)

How PageWise decides which model does what, what it knows about each model,
and what it sends. This replaces the v3 provider profiles outright: no older
settings are read or migrated. Types: `src/model/types.ts`.

## Principles

1. **Capabilities come from a source, never from a guess at the name.** No
   hand-written capability table, no name regexes.
2. **A connection is not a role.** A connection is an endpoint and its key; a
   role (assistant, vision, quick) is "this model on that connection". Roles may
   use different connections (DeepSeek for answers, OpenRouter for vision).
3. **The reader chooses what changes the result they see**: which model, how
   hard it thinks, how long it answers. Sampling, retries, steps and timeouts
   are the app's job.
4. **SDK 7 mechanisms first**: one provider per connection, the top-level
   `reasoning` option, the SDK capability catalogs, `totalUsage`, `warnings`.

## Stored config

`models.json` in the app data directory, key `models`, written through
`createAtomicStore`. Shape: `ModelConfig`. Validation is structural only; an
unreadable or wrong-shaped file is treated as empty (the reader sets up again).

- `connections[]`: `{ id, kind, label, baseURL, headers?, declared? }`.
  `baseURL` is always present and editable for every kind. `headers` and
  `declared` exist only for `openai-compatible`; its `headers` go on every
  request to it (model lists and tests too), never overriding the request's own.
- `roles.assistant`: `{ connection, model, reasoning, verbosity }`.
- `roles.vision`: `{ connection, model }`, `null` (= the assistant model if it
  can see, else local OCR only) or `"off"` (local OCR only, whatever the
  assistant can do; Setup saves it when the image test fails).
- `roles.quick`: `{ connection, model }` or `null` (= the assistant model at its
  lowest reasoning level).

Removing a connection clears every role that uses it.

## Keys and the Rust proxy

- A key is stored in the OS store under the connection `id`, **bound to the
  origin of the connection's `baseURL` at the moment it is saved**
  (`set_api_key(connection, key, baseUrl)`).
- A stored key is only ever sent to its bound origin. Changing a connection's
  base URL to another origin needs the key entered again.
- If the OS store refuses the key, the key is kept **in memory for this
  session only** and sent with each request as `apiKey`. Nothing is written
  in plaintext. The UI says so.
- `model_request` carries `connection` (an id) instead of `provider`. Rust reads
  `models.json` → `models.connections[]` to find that connection's `kind` and
  `baseURL`. A request may only go to the same origin as that `baseURL`;
  metadata and link-local hosts are always refused, and the IP policy stays
  as it is. `ollama` connections never send a key.
- Every connection is saved before it is tested, so a test always has a
  configured origin. There is no unsaved-probe path.
- A connection on this computer or the local network — a loopback, private
  (`10/8`, `172.16/12`, `192.168/16`, `100.64/10`) or IPv6 ULA address, by
  IP or by a name that resolves to one — is contacted only after the reader
  allows it, once per origin, in a dialog the system draws (47.1.0,
  `src-tauri/src/local_endpoints.rs`). The webview writes `models.json`, so a
  base URL there is not the reader's word on its own. Approvals are kept in
  `local-endpoints.list` in the app data directory, a file no webview command
  can name. Ollama on `127.0.0.1:11434` asks once, then works as before.
  IPv4 hosts written in forms only a resolver reads (`2852039166`,
  `0xa9fea9fe`, `0251.0376.0251.0376`) are refused, and through a proxy the
  target name is looked up here first and vetted the same way.

### Where a key is kept on macOS

On macOS the keys are **not** in the Keychain. They are in one JSON file,
`api-keys.vault`, in the app's Application Support folder, readable and
writable by your user account only (`0600`, folder `0700`), written
atomically, with the previous good copy in `api-keys.vault.bak`. The reason is
signing: PageWise for macOS is ad-hoc signed (docs/RELEASE.md), and the
Keychain ties an item to the signature of the app that wrote it, so every
update asked for the login password again, or lost the keys (27.0). The file
is not encrypted beyond what FileVault does for the disk, and it is included
in Time Machine and other backups of your home folder. Anything running as
your user can read it. Deleting or replacing a key rewrites both the file and
its `.bak`, so a removed key is not kept in either (47.1.0); a backup taken
before then may still hold it — revoke a leaked key at its provider. Windows
and Linux use the system credential store (Credential Manager, Secret
Service).

## Capabilities

`resolveCapabilities(connection, model)` returns `ModelCapabilities`. Each
field takes the first source that answers:

1. **SDK catalog**: `openaiModelCapabilities` (openai), `deepSeekModelCapabilities`
   (deepseek): image input, tools, reasoning efforts, reasoning on by default.
2. **OpenRouter `/models`** (openrouter): `architecture.input_modalities`,
   `supported_parameters` (tools, reasoning), `context_length`,
   `top_provider.max_completion_tokens`.
3. **Ollama `/api/show`** (ollama): `capabilities` (vision, tools, thinking),
   and the length in `model_info`. Requests ask for the window they are budgeted for (`ollamaWindow`),
   over `/api/chat`: Ollama ignores `num_ctx` on its OpenAI-compatible path (`ollama-chat.ts`, 54.0).
4. **Declared** (`openai-compatible`): what the reader stated.
5. **Table** (openai, deepseek only): context window and output limit, which
   the catalogs do not carry. A few lines, each with its source.
6. **Default**: no vision, tools assumed (the connection test proves them),
   32,768-token context, no reasoning setting.

Every answer carries its source; the UI shows it.

## Model lists

`listModels(connection)`: OpenAI-compatible `GET {baseURL}/models` (OpenAI,
DeepSeek, custom), OpenRouter `/models`, Ollama `/api/tags`. Cached per
connection for the session; embedding-only models are filtered out. Each
listed model is shown with its capabilities. One recommended model per kind
and role is kept as a starting choice.

## Call options (`policy.ts`)

| | assistant | vision | quick |
|---|---|---|---|
| `reasoning` | `auto`: low on blind early steps, the model's strongest level up to `high` once evidence exists or on the last step; a chosen level otherwise. Always clamped to the model's efforts; not sent when it has none | the weakest non-`none` level, or not sent | the weakest level (`none` if offered) |
| `maxOutputTokens` | min(model limit, 8,000), or 32,000 when it thinks and its limit is known; at most a quarter of the window | min(model limit, 8,000); a page cut off at it is failed, not kept | 300, or 1,200 with reasoning |
| `providerOptions` | by kind: OpenAI Responses `store:false`, `reasoningSummary`, `promptCacheKey`/retention, `textVerbosity`; DeepSeek `thinking:{type:"disabled"}` when reasoning is `none` | same rules | same rules |
| sampling | never sent | never sent | never sent |
| retries, timeouts | one before any words (`steady-stream.ts`), `agentTimeout()` (20 min to a local model's first word) | SDK `maxRetries`, a 60 s `timeout` | SDK `maxRetries`, a 60 s `timeout` |

`reasoning` is passed per call (the default-settings middleware cannot set it).

## Vision

Scans and figure reads go through the SDK (`generateText` with an image file
part) on the vision role's connection, with the same proxy fetch, retries and
reasoning rules as every other call.

## What the reader sees

- **Setup (one screen)**: pick a service or "another OpenAI-compatible
  address", enter a key (not for Ollama), the app lists the models and picks
  one per role by capability, a test runs one tool call (and one tiny image
  when a vision model is set). If the service has no model that can see, the
  screen says scans will be read on this computer only, and offers to add a
  connection that can.
- **Settings → Models**: the three roles (connection · model, a searchable
  list labelled with capabilities; unusable models greyed with the reason —
  since 47.0 Scans and Quick tasks are one line under the Assistant until its
  Change is pressed, and an unusable binding still says so), the assistant's
  thinking level (auto or the model's own levels), and the connections (base URL, key state,
  test; headers and declared capabilities for OpenAI-compatible). Opening a
  connection changes nothing. Answer length has no control since 47.0: a
  value stored before then still goes with each request where the model
  takes it, and survives a change of assistant model, including a pass
  through a model that takes none.
- **Each answer's footer**: the model that answered, tokens in and out (cache
  reads and reasoning tokens apart), a note when the answer was cut off
  (`finishReason: "length"`) or a setting was ignored (`unsupported` warning).

## Not exposed

temperature, topP, topK, penalties, seed, stop sequences, step limits,
retries, timeouts, toolChoice. Citation checking depends on steady tool use;
the catalogs show DeepSeek ignores temperature while thinking and OpenAI
ignores it unless reasoning is `none`; the SDK calls topK "advanced use cases
only".

## Webview ↔ Rust contract

| Command | Arguments (JS names) | Result |
|---|---|---|
| `has_api_key` | `{ connection }` | `boolean` |
| `set_api_key` | `{ connection, key, baseUrl }` | binds the key to `baseUrl`'s origin; throws when the OS store refuses |
| `delete_api_key` | `{ connection }` | — |
| `model_request` | `{ request: { id, url, method, headers: [name, value][], body, connection, apiKey? }, onEvent }` | streamed response events (unchanged) |
| `model_request_cancel` | `{ id }` | — |

`apiKey` is a session-only key (the OS store refused it) or a key typed for a
test before saving; it obeys the same origin rule. There is no `adopt_api_key`
and no plaintext mirror.
