/**
 * A tool's final output, whether its `execute` returns one (a promise) or
 * streams preliminary outputs first (an async generator, as `outline` does
 * while it builds a section map): the last value yielded is the result, as
 * the SDK's `executeTool` takes it.
 */
export async function finalToolOutput<T>(result: unknown): Promise<T> {
  if (result && typeof (result as AsyncIterable<T>)[Symbol.asyncIterator] === "function") {
    let last: T | undefined;
    for await (const value of result as AsyncIterable<T>) last = value;
    return last as T;
  }
  return (await result) as T;
}
