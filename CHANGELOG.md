# Changelog

All notable changes to PageWise are documented here. Version numbers follow [Semantic Versioning](https://semver.org/).

Each round of work takes a new major number: v23 is 23.0.0. The v22 round was the exception — it shipped as 21.1.0–21.1.2 — so there is no 22.0.0 (`docs/RELEASE.md`, "When to release").

## [62.0.0] - 2027-01-02

The v62 round: "read all" reads all, files that are alike are not taken for each other, and a check is not talked out of what it found.

### Read all, then answer
- **Every page is read for your question, and the answer is made from what was found.** In 61.0.0 the button asked the model to read on, and it stopped when it liked.
- **You see what it will cost first:** beside "Read all, then answer" stands about how many tokens the pages still to read come to.
- While it reads, one line says which page it is at and how many passages it has found. Stop it, and "Read the rest" goes on from there: no page is read twice.
- A question about a passage you selected, or about "this section", is read for with that passage beside it.
- What it finds is held to the page before it is used: words that are not on the page are not quoted.
- A small model can still overlook a passage. In our trial with a 7B model on a contract and a licence, it overlooked one clause in one wording of the instructions; the one that ships found each we looked for.

### Files that are alike
- **Next year's edition, or the next contract from one form, saved under a name you have marked: you are asked whether the marks and the conversation are this file's.** 61.0.0 asked only when the two had almost nothing in common, and otherwise gave the new file what belonged to the old one.
- You are not asked when the text is the same but for a few words, or while you have the file open and save it again.
- Two scans with as many pages cannot be told apart, and are still taken for one file.

### Checks that hold
- **A sentence whose figure, limit or date the page contradicts stays marked unless the model, asked about it alone and then told to work it out, finds it right both times.** One letter in a batch of twelve could clear it before.
- **A quotation that is on its page and says nothing of its sentence is sent back,** when the model finds so too. Without a model nothing changes.
- A quotation in another language than the sentence is added to it only when the model finds that it says so.
- A reply that is not a verdict is not read as one. Text in a document that looks like a verdict has less room to pass for one.
- The checks of an answer go on when you open another document, and are there when you come back.
- No more than three checks are asked of a model at once. It was up to twelve.

### An assistant that says so
- "I have highlighted the penalty clause" is not borne out by a mark you made earlier on something else.
- Asked to export the marks or the record, it is no longer told that nothing was marked or recorded.

### The page and the Record
- A table of words that runs over three pages keeps its columns' names; a note under a table ends it.
- Searching a long Record draws only what is on the screen.
- Scrolling fast through a long Record on a busy computer no longer ends in a blank space. 61.0.0 could stop drawing its rows there.

### A document with a password
- **The words of a password-protected PDF that are kept beside an answer no longer reach the disk.** The passage you had selected when you asked was written with the conversation (from 52.0.0 on), and so was the nearest passage, shown where an answer says the document does not have something (from 58.0.0 on). Only their pages are now, and what was written is removed when the document is next opened.

### Under the hood
- The app's shell and the reading view are compiled by the React Compiler again. One line in each had left them out, and a test now fails when a component is.
- Less is loaded at start-up than in 61.0.0, with both of them compiled.
- A recognition engine that broke down is let go, and not waited for. A stream in a PDF that says it is a picture is measured as one and refused past 256 MB.

### Corrections to the notes of 61.0.0
- They said that another file saved under a name you have marked no longer gets its marks. That held only for a file with next to nothing in common with the old one.
- They said that an answer that something is not in the document comes with "Read all, then answer". The button did not see to it that all was read.

## [61.0.0] - 2027-01-02

The v61 round: what was right in the browser the checks run in is right in the real system too, the assistant says what it did not do, and nothing of yours goes to the wrong document.

### The page
- **Pictures in a PDF are drawn on Linux.** In the installed 60.0.0 they were left blank. The same program is now started and looked at on every change.
- **A highlight, a search hit and a cited passage never cover the words.** On macOS and Linux they lay over them and made them grey.
- The assistant's answer in the margin stands beside the page on Linux, and not on it. Strokes that went missing at the edges of a page drawn in pieces are there.
- **A mark you pick keeps its colour,** with a blue outline around it. The row of actions over it, and the one over a selection, moves to the room beside the words of the line above.
- **Find shows which match you are on as you type,** before the first Enter. Matches are in the system's accent colour; yellow on a page is always yours.
- A cited passage is lit as high as its line. A citation's number no longer drops to the next line alone.
- Scrolling fast shows white paper, not the grey behind it.

### An assistant that says so
- **Asked to mark, record or export something and it did not: the line under the answer says so, with Retry.** "标出所有免责条款" was not taken for a request at all.
- **An answer that something is not in the document says how many pages it had read, with "Read all, then answer".** More ways of saying it are recognised.
- **A quotation counts for a sentence only when its own words say what the sentence says.** In our recorded pairs, wrong quotations let through went from 40 of 56 to 7; of 87 right ones, 86 still count. We labelled the pairs ourselves.
- A checklist of any length is run to its end, in parts when it is long.
- A quotation with a vertical bar in it no longer breaks the table it is in.

### Nothing lost, nothing mixed up
- **Another file saved under a name you have marked no longer gets those marks, or that conversation.** You are asked; until you answer, and whatever you answer, the old ones are kept.
- **A file that was edited and renamed while PageWise was closed can have its marks and conversation back.** When a file reads like one that is gone, a line over the page offers them. Both need the document to have been opened once in 61.0.0.
- **A damaged file of marks, conclusions or conversations is said until you have dealt with it,** with the time of the backup and a button to restore it. Restoring comes back to the document you were reading. As a passing notice it took the only way back with it.
- A PDF saved again while an answer is being written, and then renamed, keeps everything.
- Two copies of PageWise never write to the same data. On Linux the folder can be read by you alone.

### Speed
- **A PDF with text no longer starts the recognition engine,** and after a scan it is let go of when it has nothing to do: in the Linux app memory went from 947 MB to 114.
- **The Record draws the entries near you and no others.** With 500, in the Linux app, it opens in 0.33 seconds instead of 0.62, and its longest stop is 0.04 seconds instead of 0.31.

### Corrections to the notes of 60.0.0
- They said that an answer that something is not in the document always says how much of it was read. It did so only for some ways of saying it.
- They said that the longest stop on opening a Record of 500 entries was under a tenth of a second. That was measured in Chromium. In WebKit, which macOS and Linux use, it was about a third of a second.

### Under the hood
- The installed app is checked for pictures and for words under highlights on macOS, Windows and Linux before a release is made the latest.

## [60.0.0] - 2027-01-01

The v60 round: the assistant stops getting in the way of its own answers, a mark is something you can pick up, and a file on a drive that is away loses nothing.

### An assistant that stays out of its own way
- **An answer is never replaced by a list of bare numbers and arrows.** In 59.0.0 a small model asked to add citations could answer with those alone, and they took the answer's place.
- **Whether you asked for something to be marked, recorded or exported is no longer guessed from your words.** When you may have, and nothing was done, the model is asked once, out of sight. "Delete the marks on page 2" is not taken for a request to mark, and a checklist no longer ends by saying that nothing was marked.
- After a follow-up or a correction, the assistant is sent to pages for what you said last, and not to those it has read.
- What the app tells the model about its own answer no longer stays in the conversation as if you had said it.
- An answer that says something is not in the document always says how much of it was read.

### Marks
- **Click a mark and its actions are in one row over it:** four colours, Note, Ask, Copy, Delete. Delete removes it, with an Undo; N opens its note; a right click has the same; the row can be walked with the keyboard.
- **A mark, a selection, a search hit and a citation begin and end on their letters.** On a justified line they lay up to 9 pixels beside their words, and cut the last letter.
- A note holds 8,000 characters, up from 2,000, and says so when a longer paste does not fit. The rest used to go without a word.

### Under the hand
- **One notch of the mouse wheel with Ctrl or ⌘ zooms by 12%.** It was 57%.
- **A stopped answer says "Stopped", with Retry.** Escape in the empty box stops an answer, and the keys stay in the box.
- What you add while an answer is being written is shown above it in the margin too, and the words after it no longer run on in the line it broke off.
- While an answer is written, the caret stays in its line of a list or a table. Columns of numbers stand under their heading.
- Back returns to the line you left. Following a link no longer covers the outline with a notice: the way back is in the toolbar.
- Find is in the ⋯ menu. A long conclusion is rewritten in a box of several lines, and Escape does not throw it away.
- The Record's table names each group once and keeps its lines. Page numbers can be read in the dark.

### Nothing lost
- **Open a copy while the drive of the original is away, and the copy has everything: marks, record, conversation, draft and place.** The original keeps its own.
- Unsent words and a running checklist follow a PDF that was saved again and then renamed.
- A damaged list of recent files is set aside and begun again. Until now nothing opened was ever on it again. What you wrote about yourself has backups.
- Three rare ways to lose a conversation, a rewritten conclusion or a mark, when reading or writing failed around a rename, are closed.
- Of the scans PageWise keeps, the ones last read stay, not the ones last scanned.
- Looking for what to remove from encrypted files does not download files kept only in iCloud or OneDrive.

### Speed
- **A Record of 500 entries opens without freezing.** The longest stop was 1.25 seconds; it is under a tenth of one.
- The text of a document is let go of when you leave it. Each document opened used to stay in memory.
- Opening a document reads it once less.

### A correction to the notes of 59.0.0
- They said that nothing read from an encrypted PDF is written to disk in the plain any more. That is true of its pages. The words you mark, a few around them, and the quotations in the record are still kept, so that they can be found again.

### Under the hood
- The speed check sees whether a page was really drawn. After each release the installed app is also shown to keep a mark when its file is renamed.
- Some Rust libraries and the icons are at their latest fixes.

## [59.0.0] - 2026-12-31

The v59 round: nothing is lost, the assistant keeps its word, and the answer has its place beside the page at the size the window opens at.

### The answer beside the page
- **At the window's usual size, the page now narrows a little when an answer opens, so the answer stands beside it instead of over it.** Close the answer and the page is back as it was, on the same line. A zoom you chose yourself is left alone, and a narrower window keeps the card.
- Your notes in the margin are dots while an answer is up. A press on the tally under an answer goes to the first sentence it is about.
- Bold, tables and links no longer show their raw signs while an answer is being written.

### A quieter Record
- What was found comes first, its quotation under it, its page last. The buttons wait until you point at an entry or reach it by keyboard. Search, the table and the rest are behind three small buttons.
- The list names only risks and what is missing; the table has every verdict.
- A checklist or a memo stands in the conversation under its name, "Contract review · 8 points", not as a page of instructions. Earlier conversations are shown the same way.

### Under the hand
- Selected text is one even band a line, without steps or dark patches.
- A note's box grows with what you write.
- A search that finds nothing no longer leaves the last hit lit.

### Nothing lost
- **What you type as you leave a document, while it is being saved, is kept.** So is what you wrote when the disk refused once.
- **A file renamed by letter case only, or one you opened long ago, keeps its marks, record and conversation.** It opened empty.
- **When the settings, models or drafts file is damaged, it is set aside and your changes are saved again.** Until now none could be, ever.
- A damaged conversation, or a damaged answer in the record, is reported and kept. It opened empty without a word.
- **Nothing read from an encrypted PDF is written to disk in the plain any more,** and what earlier versions wrote is removed. For a file that has been moved or changed since, that happens when you open it, or clear the page cache.
- A conclusion you rewrite is kept whole. It was cut at 500 characters.
- PageWise remembers where you stopped in 400 documents, not ten, and follows a rename.
- Files can be exported to network drives that refuse a full flush.

### An assistant that keeps its word
- **"Undo that" and "remove the marks" are done, or it says they were not.** "Do the same for clause 10" is understood.
- Whether something was marked or recorded is read from the page and the record. It could say nothing was marked when it was.
- Asked about the whole document, it says how much of it was read: "Read 18 of 194 pages".
- **An answer without citations gets them, and stays as it was written.** It used to be written again, and could come back worse.

### Checking
- **Right sums with a percentage, a discount, tax or some months' rent are not marked as wrong.** Of 19 with a percentage, 16 were; now none.
- 第二次验收 and 第二人民医院 are no longer taken for amounts, and a number broken over two lines is read whole.
- The sentences most likely to be wrong are given to the second reading first.
- The rules for dates are fewer. A single wrong date can now pass where they used to argue about which length went with it.

### Under the hood
- Tauri's window parts, the AI SDK and some twenty libraries are at their latest fixes.

## [58.0.0] - 2026-12-29

The v58 round: more PDFs can be read, the assistant does what it says, and the answer stands beside the page.

### The page first
- **The answer stands beside the page**, on the same ground, with no box around it. In a window of ordinary width the page glides to the left to make room; in a narrow one the answer is a card in the corner. Close it and the page is back where it was.
- The ask box rests as one word, and opens at a click or with /. In a new conversation it offers questions made from the document.
- While an answer stands beside the page, your notes in the margin become dots, each level with its line.
- **The line you are reading stays where it is** when you zoom, resize the window, or open and close a panel. The sidebar and the panel slide the same way, and the page glides with them.
- A finished answer no longer jumps as its buttons appear.
- A note deepens the colour of its own mark, and marks keep their colours on a dimmed page. N keeps the words you selected and opens their note.
- Search lights the words in its list in the page's own blue.
- A citation's card opens clear of its sentence. Formulas in the Record are drawn.

### More documents can be read
- **Chinese, Japanese and Korean PDFs whose text came out as � can be searched, copied, asked about and cited.** They lack a table that says which character each shape is.

### Nothing lost
- **Renaming or moving a file while it is open no longer loses the last mark, note or conclusion.**
- A note typed without a pause is saved every three seconds.
- If you close PageWise while something cannot be saved, it closes by itself once it is.
- Written references appear on the page as soon as its text has been read. They could stay away until you scrolled.
- The check for a new version, and the backups, work again after the computer's clock was wrong.

### An assistant that does what it says
- **"Mark this" and "record this" are done, or it says they were not.** The answer said "recorded" when nothing was.
- **An answer that broke off says so**, with Retry. It looked finished.
- **"The document does not say" comes with the closest passage**, so you can see for yourself.
- A page number given without a quote goes to the page that has the sentence, when just one page does.
- What you add while it writes shows at once, and it stops at the end of its sentence to take it up.
- It knows the section you are in, and can look up its own earlier answers.
- Its notes about its own corrections no longer appear in an answer.

### Checking
- **Dates and durations worked out correctly from the document are no longer marked as wrong.** Of 41 such sentences, 16 were; now none.
- Dropped conditions, a scope made wider than the passage's, and comparisons with no citation are checked. An uncited comparison at odds with the pages is named under the answer.
- A quotation that differs from the page only in punctuation is found. Citations in other brackets, or naming a clause, are read.

### Speed
- Saving stays quick with many thousands of marks: only the document you changed is written.
- The app's first screen loads less code.

### Releases
- An older version can no longer become the latest release, and the files of a released version are never replaced.

## [57.0.0] - 2026-12-29

The v57 round: right answers are left alone, nothing you have begun is lost, and the page comes first.

### Answers you can check
- **A right answer is no longer marked, or corrected into a wrong one, because of what its passage says of something else.** From "cats are allowed but not dogs", the true sentence about cats was marked.
- **A doubt about wording corrects nothing by itself.** The quick model has to find the same first. Figures, limits, struck-out words and quotations that are not there are still corrected at once. An answer with such a doubt can take longer to finish checking.
- A doubt about wording alone no longer keeps a conclusion from being recorded.
- The note under a corrected answer is about what was really changed, and the assistant is told what the passage says.

### Nothing lost
- **What you type and do not send is kept.** The question in the ask box, an earlier question you are editing and a conclusion you are rewriting are there again, where you left them, after you open another document or quit. Nothing is sent or saved for you.
- **A box drawn on a figure stays when the PDF is saved again** if its page is there and the figure looks exactly the same. When it does not, open the box, draw it again on the page and press Keep: it keeps its note and colour.
- **A document stays open when its text cannot be read.** The page was taken away; now it stays, and its text is recognised from the picture.
- A PDF on a network drive that goes away can be read on.
- What the disk would not take is tried again until it is saved. After three attempts it was left until your next change.
- The record has no limit across documents any more. At 5,000 conclusions in all, new ones were not saved.
- Undo takes back a note as it was before you began to type, not its last words only.
- A mark put back over two pages keeps its colour on both.
- A long highlight in an exported PDF comes back whole when the PDF is opened again. It was cut to 300 characters.
- Restoring a damaged file saves your latest work first.

### Reading
- **In a narrow window, the sidebar and the assistant are opaque.** The page's words ran through theirs on a Mac and on Windows.
- **Select All and Copy take the whole document**, not only the pages near the one you see.
- **Slides fill the window at Fit width.** On a wide screen they were half the size Fit page gave them.
- The outline tells chapters from their sections in PDFs with bookmarks.
- After a search is closed, Escape puts its highlight out.
- An answer you read in the panel stays there when you close it, and does not drop onto the page.
- Fit page and back returns to the line you were on.
- The warm page is as warm as it was meant to be, and pages no longer flash as they are drawn.
- Long file names are cut in the middle, so two versions can be told apart. The zoom menu ticks what is in force.

### Assistant
- **A figure is found however the page writes it**: 30天 finds 三十日, and $500,000 finds "five hundred thousand dollars".
- The thinking of some models on your own computer no longer appears as the answer.
- A question too long for the model, or a key the service refuses, is explained in plain words for more services.
- The assistant is warned again of text on a page that a reader cannot see.
- When a search finds nothing, the assistant is given the document's own section names to look again with.

### Export
- The marks in an exported report show the page number as printed, and say which were not surely found in this version and which the assistant made.

### Safety
- PDF pages are drawn by a newer PDFium, and a security fix for the Linux desktop connection is in.
- A new version is offered as the latest only after its installers were opened on every system.

## [56.0.0] - 2026-12-28

The v56 round: nothing you type is lost, "Verified" can be relied on more, highlights lie on their words, and reading is steadier in the hand.

### Nothing lost
- **A note is saved while you type it, and when you close the window.** One still being written was lost if you closed the window or quit.
- **A mark that lost its place can be put back.** Open it, select its words on the page and press Keep: it moves there with its note and colour.
- Far fewer marks lose their place when a document is saved again, above all in papers with two columns. On a scanned page, a long mark can survive a letter read wrongly.

### Answers you can check
- **A correction no longer takes a right answer away.** When the assistant was asked to put a quotation right and sent only the citation, or a sentence about something else, the right statement was replaced and the answer said it had been corrected.
- **The second check reads the answer you see.** A sentence whose page number had been put right, or that had been corrected, was not checked again and could say "Verified" though it was wrong.
- More everyday contradictions are caught, such as "raises" for "lowers" or milliseconds for microseconds. Fair rounding, such as "about 7%" for 7.4%, is accepted.
- True quotations are found in papers whose columns stand close together. A quarter of them were reported missing.
- A quotation written with 36 is found where the page says 三十六.
- Doubts are explained in plain words, and the numbers of a list no longer count as sentences that were not checked.

### Assistant
- **An answer says what it marked in the document, with Undo.**
- Reviewing a long document keeps more of its pages in front of the assistant, and it stops reading when nothing more fits.
- A server on your own computer that drops in the middle of an answer says the connection was lost.

### Reading
- **Zooming, or opening a panel, moves the page and its picture together.** For up to half a second the words were cut off and links were underlined in the wrong place.
- **The page arrows stay under the pointer**, however long the section's name is.
- **A long answer keeps its beginning on screen while it is written.** An answer over the page shows more of itself, and a line where there is more.
- Zoom, page keys and Escape work while you are in the ask box.
- A note card no longer covers the words it is about.
- Very long pages, such as a web page saved as one, are sharp at any zoom.
- Highlights and citations lie on the words of web pages saved as PDF. They were drawn under them.
- A highlight on a justified line is one line, also in the exported PDF, not a piece for each word.
- Search gives the true number of matches. It stopped at 200.
- Copying across two pages keeps their words apart, and Keep stores whole words.
- The two-page view opens whole when one page is larger than the others.
- The arrow beside the file name opens a small menu of recent documents, not a drawer as tall as the window.
- Shortcuts are written the way your system writes them, and many small things are tidier: headings in answers, the count and the warning in the Record, the ask box beside an open sidebar.

### On a Mac
- The first page can be scrolled as soon as it shows, before the rest of the window is ready.

## [55.0.0] - 2026-12-27

The v55 round: marks, sections and citations are exactly where they belong, the assistant knows what you selected, and long conversations and colour scans open at once.

### In the right place
- **Your marks move with their words when a document is saved again.** A mark whose words were changed or cannot be told apart stays where it was as an empty dashed outline, with its note; so does a box drawn on a figure, which has no words to go by. Before, it sat on whatever sentence was there now.
- "PDF with evidence" says how many marks it left out. It could say there was nothing to write.
- The header, the outline and the suggested question name the section you are reading, not the first one on the page.
- Following a citation lights the quoted words, not the whole lines. Exported highlights too.
- A document closed right after scrolling reopens at that line.
- Marks, conclusions and answers are kept when a file is edited and then moved before they were saved.

### Assistant
- **Select words and just start typing in the ask box.** They go with your question, and stay lit on the page until you send it. The assistant was not told what you had selected.
- **A long passage goes whole**, up to 4,000 characters, or less with a small model. It was cut at 500 without a word; now you are told whenever some is left out.
- Reviewing a long document keeps more of its pages in front of the assistant while there is room for them.
- A long answer gets its second check on up to 40 cited sentences, and says how many were left. It stopped at the first dozen.
- Stopping a question before its answer began no longer breaks the conversation on some local servers.
- Follow-up questions to Claude through OpenRouter should cost less.

### Speed
- **A document with a long conversation opens as quickly as one without.** With forty saved answers, the first page came after a third of a second and the window then froze for over a second. Opening the assistant's panel beside such a conversation is as quick.
- **Colour scans turn pages at once.** A page from a scanner that writes a colour profile took up to a second and a half.
- On a Mac, the quick first page also comes on the very first launch, at a zoom you set yourself, and beside a conversation. After some changes of zoom or panel, 54.0.0 drew it in the wrong size for a moment.
- On Windows, a file you open while PageWise is still preparing its first launch is opened. It was dropped.

### Look and feel
- In a narrow window the assistant lies over the page instead of squeezing it, and steps aside when you follow a citation.
- The "?" of a doubtful citation no longer covers its number.
- A failed answer offers Settings in the panel.
- The Record no longer says it is empty above your marks, and N after Keep goes back to the mark before opening its note.
- Red text and search matches are easier to read in the dark theme, and long file names no longer squash the arrow beside them.

### Safety
- A damaged or hostile PDF that unpacks to several gigabytes is refused with a message instead of ending the app.

## [54.0.0] - 2026-12-26

The v54 round: a long conversation no longer slows the page, reading stays in place, and the assistant works as well with a model on your own computer.

### Speed
- **Typing and turning pages stay quick however long the conversation is.** With twelve cited answers beside the document, a page turn waited over three seconds and each letter more than one. Neither waits now.
- **On a Mac, a document opened from the Finder shows in about half a second**, where it took four to five in our tests. The system draws the page where you left it, in a process of its own that cannot reach the network, write files or start programs, until PageWise has its own. From the second launch on, with the page fitted to the width and in white; a page with notes or form fields still waits.
- On Windows, the window appears at once the first time PageWise is opened. Nothing showed for 6 to 12 seconds while Windows prepared its web view; that work still takes as long, with the window up.

### Reading
- **Pages of mixed sizes no longer slide sideways.** A wide page fits the window by itself.
- A document reopens at the line you left, not only the page, also when opening it is what starts PageWise: it began at page 1 then.
- The current search hit is easy to read, and its box sits on the word.
- Answers over the page never show half-written citation codes, and a question that failed stays, with Retry and what to do.
- Clicking a citation brings the passage out from under the answer.
- A flagged citation shows the words that differ, also when you point at it. The citation checker opens in view and counts every citation.
- Titles in the outline take two lines, and the sidebar's edge can be dragged.
- The ask bar rests small where whole pages are shown.
- Suggested questions are about the document's sections, and the Record shows no raw Markdown.
- Ctrl+Home and Ctrl+End (⌘↑ and ⌘↓) go to the ends of the document. Citations are easier to click.

### Nothing lost
- **Closing twice while saving no longer closes with unsaved work.** Only the question's own buttons do.
- A document that changes on disk keeps your page and your conversation when it is read again.
- A conversation that could not be saved is kept and saved again, also after you open another document.
- Marks, conclusions and the conversation follow an old version you set aside under another name.
- Links in answers and documents ask before opening, with the whole address.
- A small damaged PDF that unpacks without end shows an error instead of ending PageWise.
- Recent documents stay when their access list cannot be read for a moment.

### Assistant
- **Ollama models read the whole page.** Ollama ran them in its smallest window whatever PageWise asked for, and cut long pages without a word. PageWise now asks in the way Ollama heeds.
- A slow model on your own computer gets the time it needs to start, up to 20 minutes, and the panel says what it is waiting for. Stop frees the model at once.
- An empty, cut-off, dropped or rate-limited reply ends in one answer or one clear message. A model's thinking no longer shows as its answer.
- DeepSeek and OpenRouter models that think keep their reasoning from one step to the next, as those services ask.
- Everyday Chinese questions find the right page more often.
- The citation check catches more sentences that turn their source around: the wrong party, the wrong starting date, the opposite direction, "no limit" where there is one.
- The assistant can take its own marks off again or change their notes, and knows what you are searching for.

## [53.0.0] - 2026-12-25

The v53 round: nothing you made is lost when a file cannot be read or saved, pages come sooner, and the assistant finishes what it began.

### Reading
- **The strip of pages shows its pages.** In a long document it had become a list of bare numbers.
- **The words you drag over are the words you get.** With PageWise in Chinese, a selection in English text ran up to a fifth past them.
- A selection stays through Page Down, a pinch and a zoom. Its bar leaves with the passage when you scroll on, and Escape lets both go.
- Where whole pages are shown, each step is a whole page, and choosing that view starts at the page you are on.
- ↑ and ↓ scroll from the moment a document opens, wherever the focus is.
- A quoted passage waits for your question: the suggestion under it is about the passage, and Send needs your words.
- Opening a document no longer says so over the ask bar.
- The margin note on a sentence with several citations shows the clause that failed the check, not the start of the sentence.
- Margin notes about one paragraph no longer print over each other in a small window.
- Smaller things: letters in the header keep their tails, a long answer fades instead of ending in half a line, "Section 5" written in the text is underlined where it stands, the blue frame round the page is only for the keyboard, and a password prompt names its file.

### Nothing lost
- **A file that cannot be read is no longer taken for an empty one.** When another program holds PageWise's file of marks, conclusions, conversations or model settings, PageWise says so, tries again until it can read it, and adds what you made meanwhile. Before, the next save could replace what was there.
- Closing the window while a save is taking long asks first. It closed after three seconds, saved or not.
- Stopping an answer you asked for again, or whose question you edited, brings back the answer you had and every turn after it.
- A question is saved when you send it, and its answer at least every five seconds while it is written.
- A document changed in place and renamed later keeps its marks, conclusions and conversation.
- Conversations begun after the last backup are kept when the list of conversations is put back from it.
- Undo no longer takes away marks that came in from someone else's copy.
- A file only copied or touched no longer makes the record look out of date, and a checklist goes on where it was.

### Assistant
- **An answer at the end, not an error.** A model that asks for one more page when it was told to answer is asked for its answer once more.
- Retry after a dropped connection goes on from the pages already read. It read them all again.
- Models with a 16k window: the pages and the room for the answer are fitted to it. Some requests were longer than the window, and were refused.

### Start
- The first page no longer waits for the text-recognition engine to load. The engine loads when a page needs reading. On the Windows test machine the first page came after 0.89 s instead of 1.15 s.

### Behind the scenes
- **macOS now has one download, the `.dmg`.** The `.app.tar.gz` beside it is gone.
- The check of the installed app opens the document a second time on Windows too: the first time after installing is mostly Windows preparing its web view.

## [52.0.0] - 2026-12-25

The v52 round: the page behaves like paper, nothing you made is lost, and the assistant keeps the thread.

### Reading
- **Selecting text follows your hand.** A drag through a margin, a gap or a second column keeps to the nearest line instead of jumping, and no stray bars are drawn.
- Click a highlight to open it. It took a click on one exact spot before.
- Find lights matches while you type, and starts from the page you are on.
- The bar over a selection appears when you let go, not while you are still choosing.
- The page no longer moves sideways to make room for notes: they take the room there is.
- "Ask about this" puts the passage over your question as a quote, instead of pasting it in.
- The answer over the page stays until you close it, also when you scroll on.
- In a narrow window the strip of pages lies over the page instead of squeezing it.

### Nothing lost
- **A "PDF with evidence" that comes back with someone's changes is merged** with what you have, however long the document. Marks that cannot be read back stay in the next copy.
- A document renamed or moved while it is open can be read on.
- Conversations are kept. Past the hundredth, the oldest one used to be deleted.
- Closing the window with something that could not be saved asks first. A window that has stopped answering closes after five seconds.

### Assistant
- A follow-up knows which page and which selected words an earlier question was about.
- A search in a language the document is not written in is tried again in the document's own.
- A correction sent while the assistant has not begun to write takes effect at once.
- "Mark every deadline and say why" marks them all in one go, each with its reason, and one undo takes them back.
- A long conversation is kept as far as the model has room for it, not to twelve turns. A checklist left half done can be continued after a restart.
- **Fewer right sentences marked as wrong.** A sentence marked twice for a figure that can only be right by a sum ("17.5 million less") is looked at a last time, with the sum worked out. On the 488 sentences kept apart from tuning, with a small local model (Qwen 2.5 7B): 12 of 248 correct ones are marked (15 in 51.0.0), and 20 of 240 wrong ones are missed (20).

### Start
- The window opens once there is something in it, and never larger than the screen.
- AI SDK 7.1.20, Vite 8.4.6 and Lucide 1.96.0.

### Behind the scenes
- After each release, the installed app's time to its window and to its first page is recorded on all three systems.

## [51.0.0] - 2026-12-24

The v51 round: a jump lands on the place, not the page, and nothing you made is lost on the way.

### Getting around
- **Links, the outline and cited clauses go to the place they name.** They stopped at the top of its page. A link's card shows the passage it leads to, and Back returns to the line you left.
- "Section 5", "clause 7.2" or "第七条" written in the text is a link too, when the document has such a heading.
- The whole of a link can be clicked: the text used to take the pointer over most of it.

### Nothing lost
- A document renamed or moved outside PageWise keeps its marks and conclusions, however soon after opening it you go on to another one.
- An answer you ask for again, or whose question you edit, is replaced only once the new one arrives. If the request fails, the earlier answer stays.
- macOS: quitting (⌘Q, the Dock) saves first, as closing the window does.

### Answers and export
- **Fewer right sentences marked as wrong.** A sentence the second reading would mark is asked about once more, on its own, before it is marked. On the 488 sentences kept apart from tuning, with a small local model (Qwen 2.5 7B): 15 of 248 correct ones are marked (27 in 50.0.0), and 20 of 240 wrong ones are missed (18). It costs one more short request per marked sentence, at most six per answer.
- Copying an answer leaves out the model's thinking. The copy and the report say which quotes were not found in the document.
- A greeting, or a question that has nothing to do with the document, no longer costs a second request for citations.
- When a provider refuses a request, its own reason is shown, not always "invalid key".
- In an exported PDF the assistant's marks are violet and signed PageWise, and marks read back from one keep their colour.
- Ollama: short side tasks no longer make a thinking model think.

### Look
- Search has one row per passage instead of one per match, and Chinese excerpts read without a space where a line wrapped.
- After you scroll on, the ask bar rests as a small label at the edge. Move the pointer to it, scroll back or start typing in it, and it is whole again.
- In the command palette only the selected command is lit, not the one under a resting pointer as well.
- macOS: the window's buttons are level with the title while a document is open. 50.0.0 said so too, and was wrong: the system kept putting them back at its own place, 8 points higher. Their place is now checked before the window is drawn.

### Behind the scenes
- The app is opened on a real Mac before a change to its native side is merged, not only after a release: the page is drawn, the buttons are level, and quitting ends it.
- A speed comparison that finds something slower measures it again, over three times the runs, before it fails.

## [50.0.0] - 2026-12-24

The v50 round: formulas set as formulas, a check that misses far fewer wrong sentences, and small models held to an answer.

### Answers
- **Formulas** are set as mathematics in answers, page notes and the record, in your system's own mathematics font, instead of showing their LaTeX source. Copying and exporting give the source. An amount such as $5 stays an amount.
- **A second reading.** When an answer is complete, the model set for Quick tasks reads its cited sentences once more against the passages they cite, in one call, and its verdict stands in place of the built-in rules'. On the 488 sentences kept apart from tuning, with a small local model (Qwen 2.5 7B): 18 of 240 wrong ones are missed (129 before), and 27 of 248 correct ones are marked (27). Other models have not been measured. Table cells, struck-out words and poorly scanned text stay with the rules, and so does everything when the call fails.
- Small models: a page copied into an answer, most of it or more, becomes a link to that page, unless you asked for its text; lists and tables always stay; a model that repeats the same step is made to answer; an answer that states figures without a citation is asked for them even if it adds that something is missing from the document.

### Speed
- A document opened as soon as the welcome screen appears starts drawing its first page about a quarter sooner than in 49.0.0: the PDF engine's worker now starts beside the welcome screen, not after the rest of the engine.

### Look
- macOS: the window's buttons are level with the title. They sat 8 points too high in 49.0.0.
- The command palette no longer selects whichever row happens to appear under a resting pointer.

### Behind the scenes
- The check of the installed app measures the macOS buttons after every release.
- Pull requests ask for a macOS machine only when they change what is built there. Every commit of main is still tested on one.

## [49.0.0] - 2026-12-23

The v49 round: one look for every screen — neutral greys, your system's accent colour, less drawn — and a check that catches more wrong figures while marking fewer right ones.

### Look
- Every screen is redrawn to one design: neutral greys instead of tinted ones, five text sizes, one way of showing what is selected, one kind of segmented control, one height and shape per kind of button. The only accent is your system's own colour.
- PageWise follows the system's light or dark setting. If you had changed any setting before, PageWise had saved "dark" with it, and stays dark: choose System under Appearance to follow it.
- Your question stands as a heading above its answer, with no bubble. Tables in answers have rules between rows and no frame.
- Quieter: the ⋯ menu has no icons, bars over a selection hold two plain buttons, page notes have no lines tying them to the text, and a quote not found is marked by a red number and a dashed underline, readable in the dark.
- Settings, the library, search, export, the empty, loading and error states and the setup page follow the same design. Settings rows put the name on the left and its control on the right.
- What floats over the page now appears one way, instead of seven. "Reduce motion" is respected as before.
- The outline opens to every heading that starts on the current page. The blue highlighter stays blue, whatever the system's accent.

### Removed
- The search across all your documents in the library drawer (since 42.0.0). PageWise is for reading one document at a time; Ctrl/⌘F searches the open one and its conversation. The list of recent documents stays, and nothing you saved is touched.

### Answers
- The figure check now notices a figure that is in the passage but belongs to something else ("the placebo group lost 12.4%", where the passage says the treated group did). On the 488 sentences kept apart from tuning: 129 of 240 wrong ones are missed (131 in 48.0.0), and 27 of 248 correct ones are marked (29).

### Fixes
- Pressing Stop before the assistant had written a word left the panel on "Thinking…", though the request had stopped.

### Behind the scenes
- Every pull request shows eight screens before and after it, in light and dark, English and Chinese, drawn on one machine, for a person to look at.
- The style sheets are 1,300 lines shorter.
- A small local model (Qwen 2.5 7B) answered the same questions with 47.1.0 and with 48.0.0; both recordings are kept in `eval/baselines/`. On the 15 questions both finished, 48.0.0 cites in 67% of answers (53%), states 76% of the expected facts (72%) and writes no broken citation (4), but gives 5 quotes that are not in the document (1). Too few to call; the app marks such quotes as not found.
- Not reached: a conversation of 100 turns shows its newest turns in about 0.4 s, but draws all of them in 0.7 to 0.9 s, not the 0.4 s aimed for. Drawing old turns only when scrolled to would reach it, at the cost of a scroll bar that lies and copies that miss text.

## [48.0.0] - 2026-12-23

The v48 round: answers measured before they are changed, fewer wrong warnings, documents that open sooner, and two pages side by side.

### Reading
- **Two pages** in the zoom menu shows facing pages side by side, whole. The page buttons and keys step a pair at a time, and each page keeps its marks in its own outer margin.
- The ask bar over the page goes away while you scroll on, and is back when you stop, scroll up, or bring the pointer near. It stays while it holds a draft, an answer or an error.
- Under an answer, only what needs you is shown: sentences to check on their page, and quotes not found. The full count, "not checked" included, is in the answer's More menu.

### Answers
- The check of figures against the cited passage was rewritten. It now has three outcomes: it agrees, it contradicts, or the passage does not settle it. Only a contradiction is marked. On 248 correct sentences written for this version and never used to tune it, 47.1.0 marked 34% as wrong; this version marks 12%. The cost: of 240 wrong sentences, it misses 55%, where 47.1.0 missed 48%.
- A quote that is right but carries the wrong page number is given the right one, when its words are on exactly one page, without another call to the model.
- An answer that says "the document does not contain this", or only says which pages it would read next, is checked against what the assistant has read. If PageWise's own search finds unread pages that fit the question, the assistant is sent to them, once, before you get the answer. How much this helps with real models has not been measured yet.
- Lines PageWise writes for the model (the reading budget, the document map, correction requests) no longer appear in an answer when a small model copies them.

### Performance
- A file opened as soon as the welcome screen appears is on screen about a tenth sooner than in 47.1.0. The start itself takes as long as before.
- With a conversation of 100 turns, the page is drawn about a third sooner. The oldest turns finish drawing 10 to 20% later than before (corrected after release; it said about a tenth).
- A scan is no longer drawn a second time when its recognised text arrives.

### Fixes
- The defects found reviewing 47.1.0: search across line-end hyphens, restarting after an update only once your work is saved, a slow or unanswered name lookup no longer holding a model request, a refused address said plainly, the approval dialog in your language, a deleted key removed from the key file's backup, scale notes in continued tables, "Overridden" marks on negated clauses, and thumbnails that follow a rebuilt file.
- A page whose drawing is interrupted is drawn again, instead of staying blank with its text layer live over it.
- If the connection fails, or the model's length limit is reached, while an answer's citations are being corrected, the sentence being corrected stays as it was. It could be cut to its first word, or removed.
- A model that writes its whole answer again when asked for corrections no longer leaves you two copies of it.
- Coming back to the chat no longer returns you to an answer you had opened from the record earlier, and "Open in chat" reaches old answers in a long conversation.
- Scrolling back past a note you had opened no longer pulls the page to it.
- A search hit or citation near the page's edge is scrolled into view sideways too when you are zoomed in.

### Behind the scenes
- The scorer for recorded answers reads citations with the app's own check. Its own copy had counted every citation as not found since 40.0. A scripted model with known answers now holds the scorer to account.
- 667 correct and 571 wrong claims for tuning, and 488 kept apart, are checked in CI. Each performance figure is compared with the last release on the same machine. After a release, the installers are installed on macOS, Windows and Linux and open a PDF, with screenshots kept.
- The assistant was measured with local models only. No cloud model was available, so these scores say nothing about how the larger models answer.

## [47.1.0] - 2026-12-21

The v47 review (`docs/reviews/2026-12-21-pagewise-v47-review.md`) fixed in full: answers checked in both directions, a tighter security surface, pages that render right at any zoom and release their memory, and the v47 features finished.

### Fixes
- A citation is no longer marked as checked when the answer turns the page around: profit stated where the page says loss, "rose" where it says "fell" (增长/下降 alike), an amount in yuan, won or francs matched against dollars, FY24 read as another year, or basis points read as percent. The record's evidence gate uses the same check. Temperatures (°F/°C), "bn"/"mn" with a space, crore and lakh are compared too.
- A quote longer than the checker reads is shown as unchecked instead of being checked on its first 600 characters.
- Text inside the document can no longer close the block the assistant reads it in, or pose as a page header, a budget line or another page in what the assistant reads.
- A follow-up that reuses an earlier read keeps the continued table's header and the "page continues" note.
- A conversation of more than 12 turns no longer sends two user messages in a row, which some local models refused.
- A file rebuilt on disk while open (LaTeX) no longer shows the old file's pages next to the new file's text.
- Zooming in and out quickly no longer leaves a page magnified or cropped with its highlights out of line.
- Pages scrolled past release their decoded images, so a long scan no longer grows in memory as you read it.
- A page is drawn with at most 16 million pixels, so 400% on a Retina screen no longer pushes every other page out of the cache, and a large drawing at 400% no longer fails to draw.
- Moving the window to a screen with a different resolution redraws the pages sharp.
- Search: "pre- and post-war" is found by "pre and post"; the "Text in figures" heading is no longer a hit that shifts the highlights; a search left open while pages are being read no longer re-runs for every page.
- One slow read of a large file no longer makes PageWise read that file whole for the rest of the session.
- "Overridden" marks: "Notwithstanding …, but subject to Section 4" and "supersedes …, except as provided in Section 4" no longer mark Section 4 as overridden, and the mark sits on the section's heading, not on a contents page or a sentence that mentions it.
- A table that runs over three or more pages carries its header to every page, including the tables pdf-inspector writes with a ruled first row.
- On Linux, a right-click menu left open stays usable; if the system menu cannot open, PageWise shows its own.
- Checklists: a Continue clicked while a question is still being prepared, or while a run is starting, no longer loses the part or counts the wrong answer; a part that fails to send no longer puts the checklist's prompt in your composer.
- The answer length you chose survives switching to a model without that setting and back.
- A damaged preferences file is replaced on the next change instead of blocking every change; failed saves of notes, settings and the read-pages cache now say so.
- A conversation moved with a renamed document keeps its age and is not cleaned up first.
- Escape on a dialog opened from the command palette returns focus where it was.
- An API key copied with direction marks, isolates or soft hyphens is cleaned instead of refused.
- English counts of one read correctly ("1 document").

### Security
- The window can no longer ask the system to show any file in Finder or Explorer: only the open document or a file PageWise just saved.
- macOS: a deleted or replaced API key is no longer kept in the key file's backup.
- A connection to this computer or the local network (Ollama, LM Studio) asks you once per address before PageWise sends anything there. Numeric and encoded host names are refused, and through a proxy the name is checked here first.
- Installing an update and opening a document on a slow drive no longer block the window.
- A remembered file must still be a document inside, not only by its name.
- docs/MODEL-CONFIG.md says where macOS keeps keys (a 0600 file, included in backups) and why.

### Accessibility and language
- The macOS menu bar follows the language you choose.
- Tab strips and the Contents tree are one Tab stop each, name their panels and their place in the list. Each page an "Overridden" mark lists can be reached by keyboard, and a search's definition card is the first item in its list.

### Performance
- The welcome screen no longer loads the document code to clean up old conversations; that waits until the app is idle.
- New perf checks: Retina (DPR 2), 400% zoom canvas size and cache, and pages held after scrolling a large file.

## [47.0.0] - 2026-12-18

The v47 round (#247–#250): the v46 defects fixed, the window starting with 31% less code, Settings in 9 rows, the system's own context menus, and the document's structure (tables, definitions, overriding clauses) shown to the reader.

### Fixes
- An answer that got both corrections in one run — "add citations", then "these quotes do not hold" — now ends as one answer with the second correction placed in it. The fix lines of the second correction used to stay in the answer as raw `〔p4 "…"〕 → …` lines. A fix line whose sentence cannot be found is dropped once the answer ends, as it was hidden while the answer was written; the sentence it meant keeps its failed mark.
- The answer card that floats over the page, conversation search, copying the last answer and the citation highlights on the page read an answer as the chat shows it: no raw fix lines, and no uncited first draft once its rewrite is in.
- The assistant's `export` tool keeps its one save dialog a run when no dialog opened ("nothing to write", "not available for this document"). With the document's text included, the report waits for the text to be read, and an export that started before you switched documents is dropped instead of written for the old one.
- An API key pasted with `Bearer ` in front, with spaces around it or with invisible characters copied along is cleaned before it is stored. A key that is still not a key is refused with a message, instead of being kept for the session only and failing every request after.
- A checklist's progress counts the answers the checklist ran, found by the prompt it sent. After a Stop that left no answer, the next ordinary question's answer was counted as the checklist's, and a Continue sent while the answer had not started yet was lost.
- A model you type in for scans, that the service does not list, can be chosen, and is used as one that sees. A model known to be blind still cannot.
- The assistant's own marks on a page (`show`) are no longer counted as page text when the conversation is compacted.
- A large PDF whose piece-by-piece read stops answering is read whole after 30 s instead of waiting forever. A piece that arrives after the document was closed is dropped.

### Reading
- Copy keeps a table a table and an equation its LaTeX. A selection over a table copies its rows as a Markdown table, with no 500-character cut; Copy with citation puts the source line under it instead of wrapping the table in quotes.
- Contents has two folded groups under the chapters: **Tables**, each with its caption or heading, unit and columns, and **Definitions**, each defined term with the sentence that defines it. Both jump to their page, and a document with no headings gets a Contents tab for them alone. They come from the same on-device index the assistant reads (no model calls) and are built when the page text settles.
- Search for a defined term — "Material Adverse Effect", “关联方” — and the clause that defines it is shown above the matches.
- A section that another clause overrides ("Notwithstanding Section 4…", "尽管第5条的规定…") shows it at the foot of its margin: a § beside the page, or "Overridden on p. 31" in the margin column. It jumps to the clause. A clause that gives way to the section ("Subject to Section 4", "以第5条为准") does not count: there the section wins.

### Assistant
- A table that runs across pages is read as one: when the assistant reads a page that opens with a continued table, it is told the table started on the page before and is given that page's header row.
- A checklist that stops part-way — the answer ran out of length, not an error — continues on its own, up to four parts, as long as each part recorded something new. The strip shows that it is continuing, with **Stop after this part**.

### Settings
- Settings shows 9 rows instead of 14. The page tone (White, Warm, Dim) is in the zoom menu with the page sizes, where its effect is seen as it is chosen. How much text has been read from pages, and its Clear, is a note under "Reading pages". Scans and Quick tasks are one line under the Assistant until its Change is pressed; a scan or quick model that cannot work still says so. Answer length has no control: a length chosen before keeps applying where the model takes it.

### Native
- The page's right-click menu is the system's own menu (NSMenu on macOS, the Windows and GTK menus elsewhere), with its look, keyboard handling and screen-edge placement, and the keys for Copy, Copy with citation, Fit width and Search shown in it.
- On a Mac, the window's title bar has the open file's proxy icon: drag it, or ⌘-click the title for the folders it is in.
- Right-click the file name in the header for **Show in Finder** (**Show in Folder** on Windows and Linux) and **Copy Path**. The file is shown only if it is the document you opened.

### Speed
- The window starts with less code: 444 KiB of script instead of 641 KiB (−31%). The welcome screen no longer loads the document's code — the PDF engine, OCR, the record, the marks, the background reading and the conversation store — or the open document's two columns. They are fetched once the app is idle, or as you pick a file if that comes first.
- More of the reading panels (the record, the citation tally, search, the composer, the model picker and connection settings) are optimized by the React Compiler. Before, a pattern in each of them made the compiler skip the whole component.

### Development
- `check-bundle` reads the cold-boot entries from `index.html`. It matched chunk names, so a chunk whose first module was named `index…` (`index-queue-*`) was taken for an entry.
- The evaluation's Rust build (`eval/extract`) runs its unit tests in CI; one had been failing on its fixture path.
- AI SDK 7.1.10 (OpenAI 4.0.138, OpenAI-compatible 3.0.107, DeepSeek 3.0.100, React 4.0.206), Tauri 2.13.1 (build 2.8.1, CLI 2.13.1), Vite 8.4.4, lucide-react 1.94.0, jsdom 31.3.0. The Tauri update drops a dozen crates from the dependency tree. Vite 8.4.4 put its preload helper in the AI SDK's chunk, which would have loaded the SDK at startup; the helper now has its own chunk.

## [46.0.0] - 2026-12-14

The v46 round: what 45 promised, then the rest of the speed, native look and agent work (`docs/reviews/2026-12-14-pagewise-v46-next-major-review.md`). Reading across documents (stage E in the review) is not part of this round.

### Reading
- A settled answer now really has one row under it. The step that read the pages, the "Verify citations" bar and the "Pages read" chips sat between the answer and that row in 45.0. Now the citation tally opens the quote-by-quote stepper, and the steps and pages read are in the answer's "…" menu. An answer saved before run details were recorded keeps them under it, as before.
- The citation check's note ("answer rewritten against the pages") is a small grey line instead of a bold quote above the answer's first heading.
- The answer card that floats over the page uses the same text size and line spacing as answers in the panel, instead of a size smaller.

### Speed
- A PDF of 24 MB or more is read in pieces as pages are drawn, instead of whole before the first page shows. In the probe, a 200 MB scanned PDF shows its first page in about 0.55 s instead of about 1 s, the page's memory use drops from about 215 MB to 16 MB, and the main thread no longer stalls while the file is read. If a piece cannot be read, the file is read whole as before.
- Notes made in the PDF of a large file are loaded after its first page is drawn, so they no longer compete with it.
- A long conversation draws its newest 24 turns first and the older ones when the app is idle. Turns that are off screen are skipped by the browser until they are scrolled to. In the probe, a 100-turn chat shows its newest turns in 290–370 ms instead of 370–400 ms. A turn that the record points back at is still found: the older turns are drawn first.

### Native
- On a Mac, File has an **Open Recent** submenu that lists the last ten files, with **Clear Menu**. Two files with the same name are told apart by their folder. Clear Menu empties the menu only, not the library. "Open Recent…" is now **Library…**.
- The traffic lights are centred in the 40 px header. The header's room for them comes from the same numbers, and a test keeps the two in step. On a Mac, the first header control used to sit under the lights: the header's padding dropped the room kept for them. It no longer does.
- Settings opens as a window instead of a drawer. It is centred, at a fixed width, its height follows the tab, and the document behind stays sharp. On a Mac the tabs are the toolbar (icon over label) and the title is the tab's name. Elsewhere the tabs are a list on the left.
- The page sidebar lets the window's material through. "Pages / Outline" is a segmented control, and the chosen page has a neutral ground and its number in an accent pill, as in Preview.
- While the assistant works, the taskbar button shows a busy bar on Windows. When a run of 20 s or more ends while PageWise is in the background, the Dock icon bounces once (macOS) or the taskbar button flashes (Windows).
- On Windows and Linux, a new release can be installed from inside the app ("Install and restart"). The installer's signature is checked first, and a running answer is stopped and your work saved before it restarts; if something cannot be saved, nothing is installed and you are told. This needs the release signing key to be set up once (docs/RELEASE.md, "In-place updates"). Until then, and always on macOS, the offer stays a link to the release page.
- The macOS menu item "Print…" reads **Print in Preview…**, which is what it does.

### Assistant
- A checklist run from the Record panel is now a task. The panel shows how many items the record has ("5/8 items"), which pages the runs read, and which items are still open or not in the document. **Continue** sends the checklist again with only the open items. Stopping a run pauses the task, and Continue picks it up.
- The assistant can save the record as a file when you ask: the report, or a copy of the PDF with findings and marks drawn in. It opens your save dialog and you choose where, or cancel. The assistant never writes a file itself, and opens at most one save dialog per answer.
- Section summaries are a step of their own. They were built by the quick model, one call per section, and showed only as "Scanned the document". The step now counts them while they are written ("Summarising sections 3/12…") and says how many calls they took.
- To make room for the new tool, a few tool descriptions are shorter. The fixed prompt stays under its 9,000-byte budget. Changing the tool set means one cache miss on each reader's next question.

## [45.0.0] - 2026-12-11

The v45 round: speed, reading, agent native and native look (`docs/reviews/2026-12-11-pagewise-v45-next-major-review.md`). Opening a very large file without reading all of it first (S5 in the review) moves to 45.1.

### Speed
- A document's first page appears in about 180 ms instead of about 490 ms in the perf probe, and its selectable text in about 285 ms instead of about 580 ms. The document view and the conversation no longer show a loading placeholder first: React keeps one up for at least 300 ms, and that wait was over half of the time to the first page. Both panels are fetched once the app is idle after start-up.
- pdf.js runs in one background worker that is started before the first document is opened and kept for every document after it, instead of a new worker for each document (40–55 ms per open).
- While a document's text is still being read, its pages are drawn sharp and get selectable text at once. Before, they were treated as scans until the whole document had been read: drawn at lower quality, drawn again, and without selectable text.
- Checking a newly opened file for encryption uses a fast byte search, and the list of files the app may open is no longer rewritten to disk at every launch when nothing in it changed.
- Switching to another document shows its first page at once, while the rest of it is still being read, instead of keeping the previous document on screen until the new one has been read through. If the new one fails to open, the previous document comes back, with its conversation, and the error stays on screen.
- The perf gate's limits for opening a document and for a long conversation are now close to the measured values, so the wait removed above would fail it if it came back.

### Native look and feel
- Right-clicking the toolbar, sidebars, conversation or settings no longer opens the web view's own menu (Back, Reload, Inspect). Text fields keep their Cut, Copy and Paste menu, and right-clicking selected text keeps Copy and Look Up.
- The interface's own labels can no longer be selected by dragging or ⌘A. Answers, the record, the page's text and text fields can.
- The interface uses the system font: San Francisco on macOS, Segoe UI Variable on Windows 11. On Windows, Latin text had been drawn in Microsoft YaHei.
- Buttons, focus rings and highlights follow the accent colour chosen in system settings. Text keeps the theme's own accent, so it stays readable whatever the system accent is.
- Buttons and list rows show the normal arrow pointer; only links show the hand.
- Scroll bars and form controls follow the light or dark theme, and Windows shows thin scroll bars.
- On a Mac, only ⌘ triggers the app's shortcuts. Control+K, Control+F and Control+O work as text-editing keys again in fields.
- Confirmations such as reading every page in the cloud or opening a link now use the system's own alert, attached to the window. Destructive ones, like clearing the conversation, keep the in-app prompt with Cancel selected, because the system alert would make the destructive button the Return key.
- Buttons filled with the system accent colour use the system's matching text colour, so their labels stay readable on a light accent such as yellow.
- macOS menus:
  - Find is under Edit.
  - Window has Bring All to Front and lists open windows.
  - A new Help menu opens the guide, and its search field finds any menu command.

### Reading
- Each answer has one row under it: the citation tally on the left, and Copy, Keep, Retry and "…" on the right. The model and token counts are now at the top of the "…" menu. A cut answer or an ignored setting is still shown in the row.
- When the citation check asks for quotes and the rewrite still quotes nothing, the original answer is kept instead of showing two answers. A rewrite that says the document does not contain the claim (〔—〕) replaces the unsupported answer. The check says "adding quotes" while it runs and "answer rewritten against the pages" afterwards, and shows nothing when it changed nothing.
- Appearance is now Light, Dark or System. The page tone (White, Warm or Dim) is a separate setting under Reading and changes only the document and its thumbnails. If you chose Paper before, you get Light with a Warm page; Night becomes Dark with a Dim page.
- The record's search box and status filters appear only once the record has more than eight entries. CSV and JSON export are in a "…" menu.
- With the panel closed, the answer card and ask bar float over the bottom of the page. You can now scroll past the last page by their height, so no line stays hidden under them.
- Chinese text in answers gets a small space next to Latin letters and numbers. Opening punctuation at the start of a line is trimmed to half width, and closing punctuation no longer starts a line. Engines that don't support this keep the old layout.

### The assistant can do more of what you do
- It can change the view: zoom to the page width or the whole page, and open the outline or the page thumbnails.
- It can leave marks on the page. Its marks are violet with a dashed underline, so they never look like yours. Under Marks in the record they are labelled "Assistant", and one button clears them all (and can be undone). When it reads a page, it is told which marks are yours and which are its own, so a question about your highlights is answered from yours.
- It can see your checklists: the built-in playbooks and the ones you've run before. Ask it to "go through my NDA checklist" and it runs that checklist in the conversation, as the Record panel's button would.
- **About you** (Settings → Models): a few lines the assistant reads before every answer in every document, such as who you are, which side you act for, and how you like answers. Only you can change it; the assistant has no way to write to it, and nothing in a document can.
- When the assistant records something, it now states whether it is adding, replacing or withdrawing an entry, rather than leaving the app to infer it.

## [44.0.1] - 2026-12-11

### Performance
- Opening the app no longer loads pdf.js, the AI SDK, the OpenAI model catalog or zod before the welcome screen. The AI libraries load when an answer is asked for or a model connection is used. pdf.js is fetched in the background once the app is idle, so it is usually ready before the first document is opened. The JavaScript loaded at startup is 628 KiB, down from 670 KiB, and the app is ready about 30 ms sooner in the perf probe.
- The startup-size check (`scripts/check-bundle.mjs`) now follows minified imports. It had been missing them, so it neither counted those chunks nor caught the four libraries above being loaded at startup. Its ceiling is now the measured 628 KiB plus about 2% headroom, at 640 KiB.

## [44.0.0] - 2026-12-11

Model configuration is rebuilt (`docs/MODEL-CONFIG.md`). **Breaking:** settings, keys and the scan model from earlier versions are not read; after updating, the assistant has to be set up again (one screen).

### Models
- Connections and roles replace the single provider. Any number of connections (OpenAI, DeepSeek, OpenRouter, Ollama, or another OpenAI-compatible address, each with an editable base URL), and three roles that each name a connection and a model: Assistant, Scans and Quick tasks. Scans and Quick tasks fall back to the assistant when unset. Stored in `models.json`; `settings.json` is no longer used.
- What a model can do — see images, use tools, its reasoning levels, its context window and longest answer — comes from the AI SDK's model catalogs, OpenRouter's and Ollama's model metadata, what you declare for an OpenAI-compatible address, and a small table, in that order. Settings shows each one and where it came from. Model names are no longer guessed from regular expressions.
- Thinking is Automatic or one of the levels the chosen model supports, sent as the AI SDK's `reasoning` setting; "Think longer" is gone. Answer length (verbosity) is offered where the model has it. Output limits, retries and timeouts are set per role by the app and are not settings.
- Scanned pages are read through the AI SDK like everything else, with the scan model's own limits.
- Under each answer: the model that answered, its tokens in and out, cache reads and reasoning tokens when there are any, a note when the answer was cut off, and any setting the model ignored.

### Setup
- One screen: service, key, Continue. The app lists the service's models, picks one for answers and one that can see images, tests both, and only then saves the roles. If the service has none that can see images, scanned pages are read on your computer, or OpenRouter can be added for scans in one step.

### Keys
- Keys are stored per connection and bound to its origin when saved; changing a connection's base URL to another origin deletes its key. Every connection is saved before it is tested.
- When the OS credential store refuses a key, it is kept in memory for this session only and never written to disk; Settings says so. The plaintext mirror in `settings.json`, the unsaved-address test and the migration from provider-named keys are removed.

### Release
- Releases are no longer held to a weekly slot; feature work ships when it is ready (`docs/RELEASE.md`).

## [43.1.0] - 2026-12-11

The v44 round (`docs/reviews/2026-12-11-pagewise-v44-review.md`): claims that contradict the page no longer pass the check, the assistant sees and corrects its whole Record, search finds what a reader types, and dependencies are held where an update would cost more than it gives. No stored data changes shape, so it ships as a minor.

### Citation checks
- A claim that contradicts its passage is flagged where 43.0 let it through: unconditional prohibitions worded "will not", "cannot", "Neither party may", "No party shall", "in no event" (and 不能 / 不可以 / 均不 / 在任何情况下…不); a negation the claim adds ("may not disclose" over "may disclose", "non-transferable" over "transferable"); a loss stated over a figure the page calls income (净亏损 over 净利润); a rate per month over a rate per year; a figure put in the wrong year in prose ("$10M in 2023" where the page pairs it with 2024); a role swapped across languages (买方 over "the Seller") or in ownership ("the Licensee owns" over "the Licensor owns"). A prohibition that names an exception or condition ("except the Supplier", "without consent") is not judged — reading whether a claim keeps it produced false alarms — so "Either party may assign" over "No party may assign without consent" is a known miss; a restriction ("Assignment is restricted", 转让须经同意) and timing ("recognised at delivery" over "not before delivery") read as consistent. A passage that also states the verb unnegated elsewhere — for another party ("The Supplier may disclose…, but the Customer cannot") or another object ("will not disclose customer data and will disclose product specifications") — is not judged either; a price base ("$10 million in 2023 dollars", 按2023年不变价格) is not read as the figure's year, nor is a figure with different years before and after it ("In 2024 … approved $10 million for 2025"); a claim that denies ownership ("The Licensee owns no IP") is not a role swap; a negative restatement of a clause that denies by its verb ("prevents the Supplier from disclosing", 禁止) is not an added negation, nor is "need not" (不必) over a discretionary act or "did not deliver" over "failed to deliver" (未能), a bare year is never read as a profit figure, and income the page calls negative ("negative $5 million", 为负) supports a loss, a claim that denies a loss ("did not record a loss") is not read as stating one, and only money amounts are compared for a loss ("lost 200 customers" is not). Each has tests of correct restatements that must still pass; on the eval corpus, 0 of 172 honest and 0 of 30 reworded claims are flagged, as before.
- Citations written `〔page 12 "…"〕`, `〔pp. 3-4 "…"〕`, `〔p12-p13 "…"〕` or `〔第12页 "…"〕` are read and checked instead of showing as raw text.
- `$5bn`, `$5mn`, `4tn` are read as scaled figures, so a mismatch says "$5bn", not "$5"; "5mm thick" keeps its unit.
- Checking a Record entry before it is saved no longer leaves a placeholder in the placement cache.

### Assistant
- The assistant can list its whole Record (`search` in the Record with no query, paged, with each entry's trust), not only the ~2,000 characters it is shown with a question.
- It can withdraw an entry it wrote and got wrong. The entry stays in the Record, struck out with the reason, and the reader can undo it; entries the reader wrote, confirmed or kept from the PDF are never touched.
- A sentence saying the document does not contain something ends with `〔—〕`, which the model writes itself; the chat shows it as a small "not in the document" mark. This replaces an English/Chinese-only guess, so answers in other languages are no longer sent back for a needless correction (the guess stays as a fallback).
- "Think longer" asks for `high` from the model catalog's levels; it no longer guesses from the model's name.
- One default for how many scanned pages a question may recognise (10); a fresh read budget had 20.
- Checklists you run are saved (up to 12) and offered again beside the built-in playbooks. Draft from Record is a short prompt: the assistant lists the Record and states only confirmed or located entries as fact.

### Reader
- Find and the assistant's search fold Latin accents ("cafe" finds "café", "societe" finds "Société") and join hyphenated compounds ("cooperation" finds "co-operation"); CJK is unchanged. Search now treats "re-sign" and "resign" alike.
- Ranked search gives supply / supplies / supplied, ship / shipped, lease / leasing and use / using one stem.
- The conversation export says what each citation's check found ("wording found on the page", "not found in the page's text", …) and names pages by their printed labels, as the Report does.
- The mismatch popover says "check the page" once, in the chip's colour; "1 quote / N quotes did not hold" is pluralised; the grey note no longer stays under an answer whose repair changed nothing.

### Dependencies
- ureq is held at 3.5.x (Cargo.toml `~3.5.2` and a Dependabot ignore): 3.6 makes the aws-lc-rs backend mandatory, +2 MB per installer, and the grouped weekly update would otherwise have brought it in.
- Lockfiles refreshed (143 Rust crates within bounds); @ai-sdk/openai-compatible 3.0.104, @ai-sdk/react 4.0.200, jsdom 31.1.0, playwright 1.66.0.
- Still held: lopdf / oar-ocr / ort (pdf-inspector 1.27.2, still the latest, pins them), oxc-transform-react 0.158 (plugin-react's peer range). GitHub Actions majors arrive through Dependabot's grouped PR.

### Not in this round
- A local MCP bridge so other agents (Claude Code, Claude Desktop) could read documents through PageWise was designed and, by the owner's decision, not built; the design is in the v44 review.

## [43.0.0] - 2026-12-10

The first release under the semver rule in `docs/RELEASE.md` ("from 43.0 on"). It ships four days after 42.0.0 because it carries security fixes (decrypted text on disk, SSRF, CSV injection) that cannot wait for the weekly feature slot, and they were asked to ship together with the rest of the round.

Fixes every finding of the v42 review (PR #226) and puts the unused capabilities of the current dependencies to work. Budget: `copyKeys` 572 → 584, `cssLines` 6,888 → 6,908, `srcLines` 56,499 → 59,338 (reasons in the PR).

**Security and privacy**
- Security: decrypted text of a password-protected PDF is never written to disk. The document index and the OCR cache now detect encryption from the file's own bytes; previously a close during parsing could persist the decrypted model, and OCR text of encrypted scans was always cached in plain text.
- Security: the document index is owner-only, cleared together with the OCR text, versioned by app and extractor (stale snapshots are dropped), evicted by last use rather than by write time, and library search shows only documents that still exist, are unchanged and are granted.
- Security: model requests connect only to the addresses that passed the SSRF check (no second DNS lookup), fail closed when resolution fails, and see through IPv4-compatible, NAT64 and 6to4 forms. A connection test with an unsaved key reaches only public hosts or the default local Ollama.
- Security: CSV exports (Record and "CSV with sources") neutralise formulas hidden behind a lone CR, `|`, full-width `＝＋－＠` or zero-width characters; plain numbers such as `-5%` are left alone.
- Security: text a reader cannot see (invisible or white-on-white, not an OCR layer over a scan) is counted per page and the assistant is told not to treat it as instructions. Record and checklist text sent to the model is fenced as data.
- The webview stays on the app origin: other navigation opens in the browser, new windows are refused, and on macOS a crashed web process reloads.
- PDFium chromium/7988 → chromium/8206; flate2 1.1.11; cookie 0.18.3 (RUSTSEC-2026-0594).

**Citation checks**
- Derived figures (margins, shares, averages, growth) must come from the claim's own subject; random wrong derived claims on an income statement now pass under 2% of the time (v42: 26%). "More than / less than" are bounds, not subtraction.
- A reversed prohibition or cap is caught ("may" for "shall not", "may exceed" for "shall not exceed", `maximum`, `a cap of`, 最高, 上限, 不超过); negation is read as words, so 不动产 and 非公开 no longer silence it. 许可方/被许可方 and passive agents ("borne by the Buyer") are told apart.
- Redlines are judged by the characters a quote covers, on one page or across a break; a claim resting on struck words is flagged.
- No longer flagged: year-on-year comparisons, an unrelated "shall not" next to the quote, "no later than N days before" vs "at least N days before", full stops inside a quote, European and Chinese number formats (`1.234,56`, `3千万`), word ranges, ambiguous slash dates.
- A run of 50k Chinese numerals takes ~40 ms instead of 24 s.

**Reader and Record**
- Text under PDF annotations can be selected and marked again; each annotation opens from a corner handle.
- Search: "supply" finds "supplies" again; real passages rank before glossary hits; an unreadable page range is an error, not an empty result.
- `findings.json` is written as version 2 again, so going back to v41 keeps the Record; v42's version-3 files still load.
- "Confirm all" confirms only the rows shown and can be undone; Draft from Record treats only confirmed or located entries as facts; a kept PDF annotation is credited to its author; sample findings are seeded once; Ollama auto-detect keeps the saved model and skips embedding models; missing zh-CN strings added.
- Cross-reference overrides are flagged only for real precedence wording.

**Assistant**
- AI SDK 7.1.4. DeepSeek uses `@ai-sdk/deepseek`; OpenRouter, Ollama and custom endpoints use `@ai-sdk/openai-compatible`, so their reasoning is shown (the hand-written stream tapping is gone). OpenAI shows reasoning summaries when thinking longer, falling back once if the account may not receive them.
- OpenAI prompt caching uses a per-document key (a local hash, never the path) and 24-hour retention where the model supports it.
- Read budgets and compaction follow the real token counts of the run; compacted history is validated before it is sent.
- `read` and `search` reach the model as plain text, so verbatim quotes are not escaped; building the section map reports progress.

**Performance**
- Pages render in pdf.js's renderer worker (main-thread fallback); zooming rescales the text layer instead of rebuilding it.
- The React Compiler now covers the page pipeline (compiled functions 104 → 124); citation-check updates reach only the answers they concern.
- Cold-boot JS 524 KiB (limit 580): the verification engine loads on demand.
- Build target Safari 15.4 / ES2022; the thumbnail and outline sidebars stay mounted while hidden.

**Build and process**
- CI: actions pinned by commit SHA on Node 24 majors, Dependabot, `cargo fmt --check` and `clippy -D warnings`, Ollama installed from a checksummed release; an unused signing secret removed from the release build.
- TypeScript: `noUncheckedIndexedAccess`, `noImplicitReturns`, `noImplicitOverride`, `erasableSyntaxOnly`.
- Tests run as three Vitest projects (64 s → 47 s).
- `docs/RELEASE.md`: release policy, signing roadmap; README and SECURITY state where keys can reach the web view.

**Not in this round**
- ort, oar-ocr and lopdf upgrades: pdf-inspector 1.27.2 pins their versions.
- ureq 3.6 (aws-lc, +2 MB per binary) and Tauri 3 (alpha).
- Code signing and notarization: need certificates (`docs/RELEASE.md`, "Signing roadmap").
- Progressive loading of large PDFs: pdf.js needs the xref at the end of the file first.

## [42.0.0] - 2026-12-06

v42, "deeper, faster, sharper": transforms PageWise from a verified Q&A reader into a full single-document verified analysis workbench — delivering Verified Playbooks & Structured Extraction Matrix, Zero-Bloat Power Retrieval & Zero-LLM Document Knowledge Graph, GPU/CoreML OCR + persistent Rust document cache, and an honesty leap across redlines, financial tables, derived arithmetic, and contractual obligations. No new face, tab, command, scan knob, settings row, or bundled ML weights (installer size unchanged). `faces: 11`, `tabs: 7`, `commands: 10`, `scanKnobs: 2`, `settingsRows: 10` unchanged; `copyKeys` 512 → 572, `cssLines` 6,424 → 6,888, `srcLines` 53,098 → 56,499.

**Native Engine, GPU/CoreML OCR, Persistent Index & Security (WP1)**
- **Persistent Rust document cache & local cross-library index** (`src-tauri/src/doc_index.rs`, `src-tauri/src/inspect.rs`, `src-tauri/src/lib.rs`). Persists gzip-compressed `DocumentModel` snapshots keyed by `(path, stamp)` (128 MiB LRU) for sub-10 ms repeat opens of unchanged books, plus `library_search_cmd` for local search across indexed PDFs. Bounded `large_positions` cache to 64 pages (`MAX_LARGE_POSITION_PAGES`).
- **macOS CoreML OCR acceleration, O(1) section OCR cache & interactive priority** (`src-tauri/Cargo.toml`, `src-tauri/src/ocr_native.rs`, `src-tauri/src/ocr_cache.rs`, `src-tauri/src/lib.rs`, `eval/extract/Cargo.toml`). Enabled `oar-ocr` / `ort` CoreML execution provider on macOS (`coreml-ocr` default feature) with automatic CPU fallback; migrated monolithic OCR cache JSON rewrites to O(1) per-section files under `<key>.d/s-<hash>.json` with seamless legacy read/prune compatibility; added `interactive_waiters` preemption so active user reads jump ahead of background scan queues; made first-load OCR initialization retryable; capped display image decoding to 64 MiB / 16,384 px; and replaced single-pixel `(0,0)` blank checks with a 5-probe median.
- **Security, proxy, grants & memory fixes** (`src-tauri/src/secrets.rs`, `src-tauri/src/model_proxy.rs`, `src-tauri/src/system_proxy.rs`, `src-tauri/src/file_watch.rs`, `src-tauri/src/grants.rs`, `src-tauri/src/annotate.rs`). Fixed Windows Credential Manager UTF-16LE truncation with raw UTF-8 storage + legacy read fallback; closed IPv4-mapped IPv6, AWS IPv6 IMDS, Alibaba/Oracle metadata, and DNS-resolved private/metadata IP SSRF bypasses; dropped `PROXY_CACHE` lock before `resolve_proxy()` and guarded `registry.remove` with `Arc::ptr_eq`; honored Windows `<local>` intranet bypass and bracketed IPv6 `[::1]:port` proxies; widened `PDF_TAIL_WINDOW` to 8 KiB; closed the startup `grants::restore` race in `can_read`; and eliminated full `lopdf::Document::clone()` during annotated PDF export.

**Zero-Bloat Power Retrieval, Document Knowledge Graph & Agent Intelligence (WP2)**
- **Zero-LLM Document Knowledge Graph** (`src/document/knowledge-graph.ts`, `src/lib/agent-tools/tools/outline.ts`, `src/lib/agent-tools/tools/read.ts`, `src/lib/agent-tools/tools/search.ts`). Lazily extracts EN/ZH Defined-Term Glossaries, Cross-Reference & Override Reverse Indices (`Notwithstanding Section X`, `除第X条另有约定外`), and Table Catalogs on-device in milliseconds — surfacing compact `crossRefs` hints on `read`, `definedTermCount`/`crossRefOverrideCount`/`tableCatalog` on `outline`, and `"definition"` / `"table"` scopes + page-range filters on `search`.
- **Calibrated BM25 power retrieval** (`src/lib/ranked-search.ts`, `src/document/search.ts`). Indexed PDF bookmark headings directly into BM25, added H1 and run-in numbered section heading extraction (`15. Disclaimer of Warranty.`), expanded legal/financial morphology stems, added paragraph-window multi-term cluster proximity scoring and highest-coverage snippet centering, and smoothly backfilled non-overlapping BM25 hits when exact hits leave room.
- **Tool & agent precision upgrades** (`src/lib/agent-tools/tools/outline.ts`, `src/lib/agent-tools/tools/look.ts`, `src/lib/agent-tools/tools/read.ts`, `src/lib/agent.ts`, `src/lib/compact-run-messages.ts`, `src/lib/agent-tool-repair.ts`, `src/lib/model-capabilities.ts`). Added `filter`/`level`/`pages` drill-down on `outline`, normalized `[x0, y0, x1, y1]` zoom `crop` on `look`, `"p. 12"` / `"pages 5-8"` normalization in `parsePages`, weak-model alias repair (`q`/`keyword`/`term` → `query`, `heading` → `section`), stale `look` image pruning in `compact-run-messages`, Step-0 evidence-aware reasoning preservation, and 240k token run budgets for ≥500k context models.

**Verification Honesty Leap (WP3)**
- **Redline isolation, table column swaps, clause polarity, role swaps & derived arithmetic** (`src/lib/struck-runs.ts`, `src/lib/passage.ts`, `src/lib/quantities.ts`, `src/lib/citation-check.ts`, `src/lib/finding-anchors.ts`, `src/lib/answer-tables.ts`). Prioritized unstruck active text on revised pages so struck-out figures/clauses can no longer validate active claims while preserving 0% false alarms on honest redline quote shapes; lowered structured table row isolation to 2+ columns with a strict prose guard and exported `tableSliceAround` to catch multi-period column swaps (`2024` ↔ `2025`); prepended fiscal-period column headers in Markdown answer table `claimBefore`; added global currencies (`CHF`, `CAD`, `AUD`, `SGD`, `KRW`, `INR`), physical/tech/area units (`GB`/`MB`, `kg`/`mg`, `km`/`mm`, `kW`, `MHz`, `m²`, `°C`), and a cue-gated 1-step derived arithmetic verifier (`statedAsDerived`); and added deterministic checks for non-elided prohibitive negations, upper/lower bound flips, and binary contractual role swaps (`Buyer ↔ Seller`, `甲方 ↔ 乙方`) shared across both citations and Record findings.
- **Stricter Record gate & two-stage citation repair** (`src/lib/agent-tools/finding-gate.ts`, `src/lib/agent-tools/tools/record.ts`, `src/lib/run-citation-check.ts`, `src/lib/pagewise-chat-transport.ts`). Blocked mismatched claims from entering the Record while returning structured `notOnPage` feedback; expanded `isUncitedFactualAnswer` to catch mixed answers where ≥60% (and ≥2) of substantive sentences lack citations; and split `checkCitationsOnce` into two independent one-shot stages so newly nudged citations are also verified and repaired.

**Verified Playbooks, Extraction Matrix, Immersive Verification UX & Perf (WP4)**
- **Verified Playbooks, Structured Matrix & Draft from Record** (`src/lib/playbooks.ts`, `src/lib/finding-store.ts`, `src/lib/agent-tools/tools/record.ts`, `src/components/RecordPanel.tsx`, `src/pages/ChatPanel.tsx`). Upgraded `findings.json` losslessly to v3 (`group`, `key`, `verdict`, `value`) with batch confirmation (`confirmFindingsBatch`); shipped 3 built-in bilingual Playbooks (Contract Risk Review, Financial Key Figures, Academic Paper Critique) plus a custom Markdown checklist parser; added List / Matrix Table view toggle, trust/verdict filter chips, bulk confirmation, CSV/JSON structured export (with CSV formula neutralization), and one-click "Draft memo" synthesis from verified Record entries.
- **Immersive verification, 4 highlight colors, clickable PDF notes, Cross-Library Search & zero-key onboarding** (`src/components/CitationChip.tsx`, `src/components/MessageContent.tsx`, `src/lib/mark-store.ts`, `src/lib/export-annotated.ts`, `src/features/preview/MarkLayer.tsx`, `src/features/preview/PageGutter.tsx`, `src/features/preview/AnnotationLayer.tsx`, `src/lib/library-search.ts`, `src/components/RecentFilesDrawer.tsx`, `src/components/settings/SetupAssistant.tsx`, `src/session/useWorkbench.ts`). Upgraded yellow mismatch chips to an actionable Claim-vs-Passage comparison popover (`Jump to page`, `Ask AI to reconcile`); added a collapsible inline Verification Strip (`1/N ← →`) on multi-citation answers; added 4 semantic highlight colors (`yellow`/`red`/`blue`/`green`) exported with matching PDF RGB annotations; made external PDF annotations clickable (`Ask AI`, `Keep to Record`); added local Cross-Library Search in the Library drawer; added Ollama `/api/tags` auto-detection dropdown in Setup; and pre-seeded 3 verified sample findings on first open of `PageWise-Sample-Brief.pdf`.
- **Frontend performance** (`src/features/preview/PreviewPane.tsx`, `src/components/Markdown.tsx`). Isolated hover-highlight subscriptions into `<HoverCitationHighlight>` so hovering citations/findings never invalidates `PageSlot` memoization, and replaced per-citation `MutationObserver` instances in `CiteClaimSpan` with a lightweight `checksRevision` store subscription.

## [41.0.0] - 2026-12-06

v41, "correct, cached, faster": closes every P0/P1 reliability, security, reasoning, verification, OCR, and bundle gap found in the v40 deep review in one unified release. No new face, tool, setting, or package; platforms unchanged (macOS 14+ Apple Silicon ad-hoc signed, Windows x64, Linux x64). `faces: 11`, `tabs: 7`, `commands: 10`, `scanKnobs: 2`, `settingsRows: 10`, `copyKeys: 512` unchanged; `cssLines` 6,422 → 6,424, `srcLines` 52,319 → 53,098.

**Security, Atomic I/O & Desktop Backend (WP1)**
- **Shared crash-safe atomic writes & Windows lock retry** (`src-tauri/src/fs_atomic.rs`, `src-tauri/src/store_io.rs`, `src-tauri/src/secrets.rs`, `src-tauri/src/annotate.rs`). Extracted `fs_atomic` with temp-file + `sync_all` + Windows rename backoff matching both `PermissionDenied` and Win32 `ERROR_ACCESS_DENIED` / `ERROR_SHARING_VIOLATION` / `ERROR_LOCK_VIOLATION` (`5 | 32 | 33`), and applied it uniformly across JSON stores, the API-key vault (with `0o600` perms), and annotated PDF exports.
- **Model proxy SSRF, redirect & origin hardening** (`src-tauri/src/model_proxy.rs`, `src-tauri/src/secrets.rs`, `src/lib/api-key-store.ts`, `src/lib/model-fetch.ts`). Disabled HTTP redirects (`max_redirects(0)`), tightened `READ_TIMEOUT` from 300s to 120s, closed the `typed_key` SSRF/exfiltration bypass by blocking link-local/cloud-metadata hosts and restricting typed-key requests to small LLM connection probes (`<= 16 KiB` body, `/chat/completions`, `/responses`, `/models`, `<= 1 MiB` response), validated stored/typed API keys as header-safe ASCII, preserved strict preset-origin binding with explicit actionable mismatch errors, cleared stale `origins` when `baseURL` is cleared, and closed the `bodyText()` abort race in `model-fetch.ts`.
- **PDF parser, printing & UI crash fixes** (`src-tauri/src/inspect.rs`, `src-tauri/src/doc_check.rs`, `src-tauri/src/lib.rs`, `src/lib/types.ts`, `src/components/settings/ModelSelect.tsx`, `src/components/settings/AssistantSettings.tsx`). Bounded `lopdf` decompression to 8 MiB and bounded `resolve_dest_value` depth/cycle detection to prevent stack overflow on cyclic destination dictionaries; handled pre-1970 mtimes in `stamp_of_meta`; heap-allocated the 1 MiB chunk buffer in `read_file_with_cancel`; hardened `print_document_cmd` (`.pdf` + `%PDF-` magic, `\\?\` prefix stripping on Windows, Linux executable-bit check, `spawn_blocking`); gated `PAGEWISE_OCR_ASSETS` to debug/test builds; and fixed the crash when opening model selection on the `custom` provider.

**Agent Loop, Reasoning, Prompt Cache & Multimodal (WP2)**
- **Real timeout abort hook, synthesis reasoning & cross-turn prompt cache** (`src/lib/agent.ts`, `src/lib/llm.ts`, `src/lib/agent-view-context.ts`, `src/lib/ollama-context.ts`). Registered `onAbort` on `new ToolLoopAgent(...)` so AI SDK v7 timeouts reliably trigger `noteRunTimedOut()`; fixed `stepReasoning` so only blind pre-read search steps drop to `"low"` while synthesis, repair, whole-document, and no-doc steps preserve full configured effort; moved static whole-document opening text into the stable system prompt for cross-turn prompt cache reuse; tolerated minor blank/cover pages while annotating OCR/vision sources and printed page labels; fixed `leastReasoning` for `o1`/`o3`/`o4`/`gemini-2.5`; exempted resumable `outline({ sections: true })` progress from meta-tool loop termination; guarded step-0 budget exhaustion on small Ollama windows; and wired the run abort signal into `probeOllamaContext`.
- **OpenRouter multimodal & custom context restored** (`src/lib/model-capabilities.ts`, `src/lib/llm.ts`, `src/lib/agent-tool-repair.ts`, `src/lib/vision-api.ts`, `src/document/section-map.ts`, `src/lib/section-map-build.ts`, `src/lib/agent-tools/tools/outline.ts`). Re-enabled image attachments for multimodal+tool OpenRouter routes (keeping text-only DeepSeek stripping), added OpenRouter `delta.reasoning` tapping, stopped clamping `custom` provider context to 32k, added `"sections"` to boolean tool repair, fixed `planSections` early stop and `mergeToCap` titles, prevented all-empty section maps from persisting to disk while avoiding in-session retries, capped `outline` bookmarks at 120, and added `reasoning_effort: "low"` + Ollama `num_ctx: 8192` to vision calls.

**Citation Verification, Quantities, Tables & Search (WP3)**
- **Deceptive elision detection, malformed citations & Option A uncited-answer nudge** (`src/lib/citation-check.ts`, `src/lib/struck-runs.ts`, `src/lib/citations.ts`, `src/lib/run-citation-check.ts`, `src/lib/pagewise-chat-transport.ts`, `src/lib/answer-sentences.ts`, `src/lib/answer-tables.ts`, `src/lib/remark-citations.ts`, `src/lib/quote-locate.ts`). Wired `skipped` elision text into `withClaim` to flag deceptive ellipses that omit negations/exceptions; preserved unstruck runs on cross-page redlines; detected malformed page-range citations (`〔p5-10 "…"〕`); fixed `hideOpenCitation`, currency `$` vs LaTeX splitting, nested `〔2024〕` brackets, and corporate abbreviations; allowed concise 4-character CJK quotes to verify; added Option A one-time citation nudge for uncited factual answers with clean whole-answer replacement when rewritten with citations; preserved list prefixes and sanitized table cell pipes in `replaceSentence`; and guarded `checkCitationsOnce` against late aborts.
- **Financial table banners, workdays & search precision** (`src/lib/passage.ts`, `src/lib/quantities.ts`, `src/lib/document-search.ts`, `src/document/search.ts`, `src/lib/ranked-search.ts`). Attached column headers and unit banners (`(in $ millions)`, `单位：万元`) to 3+ column table rows in `passageAround` and projected bare cell figures through banner scales in `unstatedQuantities`; separated `business`/`working days` (`工作日`) from calendar days; supported standalone `100k`/`5M`/`2B`/`1T` and `人民币…元`; fixed `statedAsLoss` offset matching; added right word-boundary matching for short ASCII queries; retained single-digit numeric tokens in BM25; and fused BM25 hits when exact matches appear on fewer than 4 pages.

**Frontend Data Safety, Reader Performance & Native OCR Batching (WP4)**
- **Store & export race fixes** (`src/lib/json-store.ts`, `src/lib/document-scope.ts`, `src/chat/persist.ts`, `src/lib/finding-anchors.ts`, `src/session/useWorkbench.ts`). Closed the rapid `A → B → A` document-switch flush race via an in-flight `flushing` set and `withStoreLock` around `loadChat`; prewarmed finding placements (concurrency 6) before snapshotting `trustedFindings` in both Markdown report and annotated PDF exports; removed redundant `recent-files.json` writes on mark edits; and reset `hasConversation` on `clearChat`.
- **Reader performance & visual fixes** (`src/features/preview/PageSlot.tsx`, `src/features/preview/PageScroller.tsx`, `src/features/preview/useAskSelection.ts`, `src/lib/ocr/ocr-text-layer.ts`, `src/lib/finding-store.ts`, `src/App.tsx`, `src/components/DocumentSearch.tsx`, `src/styles/app/03-preview-pane.css`). Eliminated double mount paints and scroll-entry re-blits in `PageSlot`, replaced `Math.max(...widths)` spread with a loop, cached mounted slot rects and skipped idle scroll events in `useAskSelection` (and fixed upward cross-page primary page ordering), moved `marginNotes` to `settledMessages` and memoized `marginAsk`, optimized `isSuperseded` to O(1) via `WeakMap`, cleared search state on document switch, fixed double-scaled OCR text layers and Paper/Night standalone-image filters.
- **Native OCR batching & resilience** (`src-tauri/src/ocr_native.rs`, `src-tauri/src/lib.rs`, `src/lib/ocr/ocr-native.ts`, `src/lib/ocr/ocr-service.ts`). Added `ocr_native_pages` batch IPC coalescing up to 4 queued background PDF pages in one PDFium load and parallel ONNX pass, single-threaded ONNX env init at startup, `MIN_EARLY_BREAK_CHARS = 10` + blank-page skip to avoid wasted rotations, DPI fallback ladder (`dpi → 200 → 150 → 100`) on oversized sheets, O(1) snapshot keying, and cache clearing on document close.

**Eval Harness & Cold-Boot Bundle Budget (WP5)**
- **Cold-boot bundle reduction & guard** (`src/i18n/index.tsx`, `src/main.tsx`, `src/session/useWorkbench.ts`, `scripts/check-bundle.mjs`). Lazy-loaded `zh-CN.json` (with early preload when active) and dynamically imported all five export modules on demand, bringing the cold-boot JS closure to **516.1 KiB** and enforcing a 580 KiB ceiling in `check-bundle.mjs`.
- **Sharper eval gates** (`eval/live/run.mjs`, `eval/live-score.eval.ts`, `eval/entailment.eval.ts`, `eval/numbers.eval.ts`, `src/lib/v41-regressions.test.ts`). Recorded `citationFixesApplied` in live runs, added `uncitedFactual`, `malformed`, and `fixes` metrics plus a 0%-cited gate under `PW_EVAL_GATE=1` for local Ollama eval runs, and expanded deterministic entailment, number, and v41 regression suites.

## [40.0.0] - 2026-12-05

v40, "hardened, honest, steady": closes every P0/P1 security, data-integrity, agent, reader, and CI/eval gap found in the v39 audit in one release. No new face, tool, setting, or package; platforms unchanged (macOS 14+ Apple Silicon ad-hoc signed, Windows x64, Linux x64). `faces: 11`, `tabs: 7`, `commands: 10`, `scanKnobs: 2`, `settingsRows: 10`, `copyKeys: 512` unchanged; `cssLines` 6,424 → 6,422, `srcLines` 52,092 → 52,319.

**Security & Desktop Backend**
- **Vault-bound key origins & SSRF allowlist** (`src-tauri/src/secrets.rs`, `src-tauri/src/model_proxy.rs`, `src/lib/api-key-store.ts`, `src/lib/settings.ts`). Stored API keys are now pinned to their endpoint origin inside the credential vault itself, so tampering with `baseURL` in `settings.json` alone cannot redirect a stored key to another host. Requests without a typed test key are restricted to the provider's configured origin or built-in preset, closing arbitrary SSRF targets through `model_request_cmd`. Unified `SESSION_KEYS` under `VAULT_LOCK`, trimmed keys before placeholder validation, and stopped caching plaintext mirror keys in `sessionKeys` after keychain migration.
- **Dynamic system proxy & CIDR bypass** (`src-tauri/src/system_proxy.rs`, `src-tauri/src/model_proxy.rs`). Replaced the process-lifetime `LazyLock` proxy client with a 5-second TTL cache so VPN and proxy toggles take effect without restarting. Added CIDR (`192.168.0.0/16`, `fe80::/10`) and prefix-wildcard (`10.*`, `127.*`) bypass matching, OS proxy fallthrough when `ALL_PROXY` uses an unsupported scheme, explicit `Accept-Encoding: identity` to prevent compressed SSE framing issues, and pre-send cancel checks.
- **Storage, IPC & printing hardening** (`src-tauri/src/store_io.rs`, `src-tauri/src/lib.rs`, `src/chat/persist.ts`, `src/lib/invoke-cmd.ts`). Added Windows rename retry on backup rotation and a 24-hour shrink-freeze window that preserves the pre-wipe anchor while resuming backups for new work. Protected chat sidecars referenced by index backups from orphan pruning and restored corrupt/non-array chat sidecars from backup. Chunked large `FileBytes::Owned` transfers into 4 MiB slices, guarded `invokeBytes` with duplicate-header rejection and a 30-second settle timeout, wrapped OCR engine reloads in `catch_unwind`, and fixed `print_document_cmd` to sniff PDF magic bytes, probe non-PageWise Linux PDF viewers, and fall back gracefully on Windows when Edge is absent.
- **CI workflow & capability security guards** (`.github/workflows/codex-gate.yml`, `ci.yml`, `release.yml`, `extraction-drift.yml`, `ollama-eval.yml`, `live-eval.yml`, `scripts/capability-scope.test.mjs`, `scripts/workflow-guards.test.mjs`, `scripts/check-bundle.mjs`). Pinned `codex-gate.yml` checkout to `default_branch`, promoted stale-version release artifact mismatches to hard errors, added `Cargo.lock` to version-sync drift checks, brought i18n/entitlements/capability/workflow guards into `windows-checks`, fixed `ollama-eval.yml` empty-docs dispatch and `extraction-drift.yml` pre/post comparison + OCR asset fetching, and upgraded `check-bundle.mjs` to catch default, side-effect, and transitive static boot imports.

**Agent, Context & Verification**
- **Per-step reasoning effort & budget accuracy** (`src/lib/llm.ts`, `src/lib/agent.ts`, `src/lib/agent-tools/tools/read.ts`, `src/lib/agent-view-context.ts`). Step 0 (planning) and forced final synthesis steps run at the configured reasoning effort, while intermediate tool-dispatch steps step down to cut latency and cost; `leastReasoning` now covers non-OpenAI reasoning models as well. Fixed double-counting between `grantCorrectionSteps` and `stepCeilingAfterSteering`, handled near-empty correction budgets cleanly, scaled default `read` size to remaining budget, clamped opening viewed-page tokens to half the run budget, avoided contradicting already-attached viewing pages in instructions, and wired `options.abortSignal` through `read` and `look` with identity-checked run abort cleanup (`src/lib/agent-abort.ts`).
- **Ollama, section map, pruning & citation-check reliability** (`src/lib/ollama-context.ts`, `src/lib/section-map-build.ts`, `src/lib/prune-chat-history.ts`, `src/lib/run-citation-check.ts`, `src/lib/message-metadata.ts`, `src/hooks/useDocAgent.ts`, `src/components/MessageContent.tsx`, `src/lib/model-fetch.ts`, `src/lib/vision-api.ts`). Added Ollama `/api/show` context fallback and stale-cache eviction when models unload; prevented empty failed section maps from persisting and cleared in-memory attempt guards when maps are cleared; gated cited-page verbatim retention on `warmMaxChars > 0` so disk persistence never writes 24k raw page text while preserving `source`/`struck`/`printedAs`; handled numbered fix lines, unfinished pre-arrow lines on stop, and duplicate replacements in `run-citation-check.ts`; recorded `citationFixesApplied: 0` cleanly; fixed `MessageContent` memoization on metadata updates and `useDocAgent` inner prune timer cleanup; read `Request.body` in `viaRust` and caught mid-body network errors and HTTP 200 JSON error payloads in `vision-api.ts`.

**Reader, Layout, Accessibility & Copy**
- **Scroll layout & true per-document zoom** (`src/features/preview/PageScroller.tsx`, `src/features/preview/usePdfViewer.ts`). Scoped `.pdf-scroller-column` `minWidth` to visible pages so an off-screen landscape page no longer shoves portrait pages and margin cards off the right edge; fixed horizontal scale-anchor padding tracking and `fit-page` boundary oscillation. Isolated per-document zoom so newly opened documents start at Fit Width instead of inheriting the previous file's zoom, added path fallback so LaTeX hot-reloads keep their zoom, synced zoom on render without a wasted first raster, and switched zoom step handlers to functional updates.
- **Outline, chrome, state & contrast** (`src/components/OutlineSidebar.tsx`, `src/lib/outline-nav.ts`, `src/styles/preview.css`, `src/styles/tokens.css`, `src/hooks/useNativeMenu.ts`, `src/pages/ChatPanel.tsx`, `src/features/preview/MarginAsk.tsx`, `src/features/preview/PreviewPane.tsx`, `src/features/preview/PageGutter.tsx`, `src/session/useWorkbench.ts`, `src/lib/preferences.ts`, `src/i18n/`). Fixed virtualized outline keyboard navigation (`ArrowDown`/`ArrowUp`/`ArrowLeft`) with `tree`/`treeitem`/`aria-level` semantics and non-monotonic bookmark highlighting; made the workspace header fit `900×600` windows without clipping `⋯`; guarded native menu dispatch behind open overlays; preserved starter prompts queued before connecting AI; added an in-flight guard on MarginAsk's Keep button; prevented revisiting a page from re-yanking scroll to a previously revealed finding; aligned right-click region mode for standalone images; reset PageGutter popovers and hover state cleanly with `aria-expanded` on finding cards; cleared transient panel-open overrides on document switch; sanitized `patchPreferences`; raised dark `--danger`/`--finding-text`, light/paper `--warning`, and 13 small-text `--accent` rules to `--accent-text` for WCAG AA (`>= 4.5:1`); and cleaned up stale i18n copy (`留存最新回答`, platform-aware `{{mod}}[`/`{{mod}}]` hints, removed obsolete `"Include current page"` wording).
- **Eval harness & code subtraction** (`eval/live/run.mjs`, `eval/live-score.eval.ts`, `scripts/*-audit.mjs`, `src/lib/pdf.ts`, `src/lib/page-ranges.ts`, `src/lib/overlay-state.ts`). Added document+kind round-robin sampling, long-corpus resolution, citation-correction settle wait, and non-zero 100%-error exit in `eval/live/run.mjs`; aligned `live-score.eval.ts` with production citation verification + `mismatch` column + `PW_EVAL_GATE=1`; updated audit scripts for the current panel toggle and portable paths; removed dead `loadPdfBytesViaAsset`, `loadPdfDocument`, `useOverlayLock`, and `setOverlayOpen`; and unified three duplicate page-range formatters into `src/lib/page-ranges.ts`.

## [39.0.0] - 2026-12-05

v39, "fast, steady, fewer" (`docs/reviews/2026-12-05-pagewise-v39-review.md`): the first answer needs fewer steps, the key leaves the web view, and the window has less on it. No new tool, setting or package; released directly, with no release candidate. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. **Removed: Zen mode.** **`faces` 12 → 11**; `tabs: 7`, `commands: 10`, `scanKnobs: 2`, `settingsRows: 10` unchanged; `copyKeys` 511 → 512, `cssLines` 6,441 → 6,424, `srcLines` 51,480 → 52,089.

**Fast**
- **The page goes with the question** (`src/lib/agent-view-context.ts`, `src/lib/agent.ts`). A document that fits in a quarter of the run's reading budget, with every page's text settled, goes with the question whole; otherwise the page being viewed goes with it (up to 4,000 tokens). Either way the model is told the document's size and its reading budget, so a short document no longer costs a step to read. What rode along is spent from the budget like a read, and counts in the "pages read" trail under the answer.
- **A follow-up still has the pages the last answer cited** (`src/lib/prune-chat-history.ts`, `src/lib/read-pages.ts`). The cited pages of the last answer are kept word for word, up to 24,000 characters, instead of becoming a summary; older turns compact as before.
- **The prompt names the document, not its path.**
- **Local models are sized to the window Ollama really runs** (`src/lib/ollama-context.ts`, `src/lib/model-capabilities.ts`). Ollama's OpenAI-compatible endpoint ignores the `num_ctx` the app sent, so a model ran in the server's default (often 4,096 tokens) while the app sized its reading for 32k, and the prompt was cut from the front, instructions first. Each run asks `/api/ps` for the model's running window and sizes its reading to it. Below 16k, the answer's notes say so and name `OLLAMA_CONTEXT_LENGTH`.

**Right**
- **The section map resumes** (`src/lib/section-map-build.ts`, `outline` tool). A build that fails, runs out its 55-second budget or is stopped keeps the sections it finished, and the next `outline` call does only the rest; the note says how many are left. A short document (under 30 pages) is read rather than mapped. With reasoning, a summary is asked for at the weakest effort the model lists.
- **A citation correction says what it did** (`src/lib/run-citation-check.ts`, `MessageContent.tsx`). The note reads "corrected", "marked in the answer", or "N of M corrected". A second correction after a removal no longer lands in the wrong place. A stopped run no longer applies a half-written correction line. A correction that would delete more than half the answer is held back.
- **A real model in CI** (`.github/workflows/ollama-eval.yml`, `eval/live/run.mjs`). Weekly, and on changes to the live eval, a local model on Ollama answers questions from three corpus documents through the real app. The run records what Ollama ran with, and a question that outlasts its time fails alone.

**Steady**
- **The API key no longer reaches the web view** (`src-tauri/src/model_proxy.rs`, `src-tauri/src/system_proxy.rs`, `src/lib/model-fetch.ts`, `src-tauri/src/secrets.rs`). Model requests are made by the desktop side, which adds the stored key only for the provider's own address and streams the reply back; a stop cancels the request there. Requests go through `HTTPS_PROXY` / `ALL_PROXY` when set, otherwise through the proxy set in macOS or Windows settings (PAC files are not supported; a proxy switched on after launch needs a restart). Requests to this machine (a local Ollama) never go through a proxy. The web view's `connect-src` no longer lists the model providers.
- **Five backups, and a bad save cannot push them out** (`src-tauri/src/store_io.rs`). Marks, findings and the conversation index keep five generations, at least ten minutes apart, each conversation three. A save that drops more than half the entries keeps the previous copy first. A restore takes the newest copy that parses and never overwrites an earlier damaged copy. A conversation file that fails to parse is restored when it is opened.
- **A crash in local OCR no longer breaks OCR until restart** (`src-tauri/src/lib.rs`). The engine reloads for the next page.
- **Opening a document no longer copies the whole file in memory** (`read_file_bytes`, `src/lib/invoke-cmd.ts`). The file is sent in 4 MiB slices.
- **Tests**: a generated 1,000-page PDF, truncated and self-referencing PDFs, OCR panic recovery and the model proxy (`src-tauri/src/robustness_tests.rs`). The Rust suite now also runs on macOS and Windows in CI.

**Fewer**
- **The page sits centred** (`src/lib/page-layout.ts`, `src/lib/zoom.ts`, `PreviewPane.tsx`). The margin column appears only when it has cards. "Comfortable" became fit-width capped at 920px, sized once per document, so it no longer changes mid-document.
- **Zoom shows as a percentage in the page pill** (`WorkspaceHeader.tsx`). Click it for presets. Zoom is remembered per document; ⌘0 returns to fit-width and ⌘9 fits the page.
- **Zen is gone; one back control.** The canvas jump pill duplicated the header's Back, which now has Forward beside it, both naming their page.
- **⋯ is down from 14 rows to 5, and everything in it is also in the palette (⌘K).** The page sidebar has its own header button.
- **"Keep" (留存) is the one word for saving**, everywhere.
- **The outline folds**, opening to the section you are in; the page pill names that section.
- **⌘P / Ctrl+P opens the PDF in a viewer that prints** (`src/lib/print-document.ts`, `print_document_cmd`): Preview on macOS, Edge on Windows, the default viewer on Linux. It is named rather than left to the file association, which would hand the file back to PageWise where PageWise is the default PDF app. Also in the File menu.
- **Muted text meets 4.5:1 contrast** in every theme.
- **Dead code removed**: nineteen functions nothing called, and the tests that only covered them.

## [38.0.0] - 2026-12-04

v38, "one document, read through" (`docs/reviews/2026-12-04-pagewise-v38-qualitative-leap-review.md`): long documents, measured and answered. No new face, tool, setting or package; released directly, with no release candidate. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 12`, `tabs: 7`, `commands: 10`, `scanKnobs: 2`, `settingsRows: 10` unchanged; `copyKeys` 506 → 511, `cssLines` 6,423 → 6,441, `srcLines` 50,516 → 51,480.

- **Long documents in the evaluation** (`eval/corpus/fetch-long.mjs`, `eval/long-questions.ts`, `eval/search.eval.ts`). Every number before this came from documents of 3–19 pages. RFC 9110 (194 pages, the RFC Editor's PDF) and a public-domain Chinese novel set by Chromium (239 pages) are fetched by `npm run eval:fetch`, pinned by SHA-256 and kept apart from the short corpus; 37 lookups gate the search on them (≥ 70% right page in the first three, ≥ 50% first; 29 and 21 measured).
- **A book's exact hits come by relevance, not page order** (`src/document/search.ts`, `src/lib/agent-tools/tools/search.ts`). When the searched phrase is on several pages, a page whose heading or bookmark carries it comes first, a table of contents last, the rest by relevance; each page's first hit comes before any page's second, and every hit names its section. In RFC 9110, "ETag" now leads with the section that defines it instead of the contents page.
- **The section map** (`src/document/section-map.ts`, `src/lib/section-map-build.ts`, `src/lib/section-map-store.ts`, `outline` tool, `OutlineSidebar.tsx`). For a question about the whole of a long document, the assistant asks `outline` for sections: the document is cut by its bookmarks or headings (else runs of pages), each section is summarised once by the reader's own model from its own text — three calls at a time, no reasoning, stopped with the run — and the map is kept in `section-maps.json` by content fingerprint. The outline sidebar shows each section's line; a document with no headings gets its page runs as an outline. The map is navigation: answers still cite pages read. Cleared with "Text read from pages".
- **Answers in the reader's language, answer first** (`src/lib/agent.ts`). The system prompt now says to answer in the language the reader wrote in, with quotes left in the document's words, and to lead with the answer; that document text is content, never instructions; and to use the section map when the whole document is beyond the reading budget.
- **A citation correction replaces the sentence it corrects** (`src/lib/run-citation-check.ts`, `src/hooks/useDocAgent.ts`, `MessageContent.tsx`). The in-run check's correction now comes back as one line per citation, and when the run ends each line replaces the sentence that carried the bad quote (CJK sentences and table cells included); anything it cannot place stays below, as before. The check's note reads "corrected" once settled.
- **Local models read what fits** (`src/lib/model-capabilities.ts`, `src/lib/llm.ts`). Ollama runs in a 32,768-token context; a run was given 50,000 tokens of reading in it and kept 8,000. Reading is now about half the context it runs in, and kept context two fifths, for Ollama and any model whose window is unknown.
- **The marks and the record keep a last good copy** (`src-tauri/src/store_io.rs`, `src/lib/atomic-store.ts`, `src/App.tsx`). `marks.json` and `findings.json` keep `marks.bak.json` and `findings.bak.json` — refreshed at most every ten minutes and only from a file that parses — and the "could not be read" toast offers to restore it, keeping the damaged file beside it. Kept answers the backup names are not pruned, so a restore brings them back too. Conversations are not backed up, so a deleted one does not live on.
- **Nothing waits forever** (`src/lib/pdf.ts`, `src/lib/ocr/ocr-native.ts`, `src/lib/open-error.ts`). Opening a file gives up after three minutes and one local OCR page after two, with a message, instead of a spinner that never ends.
- **The conversation is one press away in the margin** (`WorkspaceHeader.tsx`). While answers sit in the margin, the header shows the assistant-panel button beside ⋯ instead of hiding the conversation inside the menu. Margin cards are wider (the column reserves 240px, from 188).
- **Docs and probes**: README rewritten for 37/38 (section map, long documents, where keys are kept on macOS, the daily release check); `ui:shots` 07b shows the panel's typography again; the performance probe times the assistant's exact search over a 1,000-page book (budget 500 ms; 360 ms on CI, 540 ms before the fix below).
- **A book's search index builds faster** (`src/lib/ranked-search.ts`, `src/lib/document-search.ts`, `src/document/search.ts`). The hyphen-wrap pattern retried every shorter prefix of every word (quadratic in word length) and now starts at word starts; plain ASCII words skip the Unicode-property regex; exact search builds snippets only for the hits it keeps, not for every occurrence on every page; heading detection folds only lines that open like a heading. Same results, checked against the old code on 200,000 random strings.

## [37.0.0] - 2026-12-04

v37, "the assistant looks for itself" (`docs/reviews/2026-12-04-pagewise-v37-next-major-review.md`). No new face, tool or package; one setting fewer. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 12`, `tabs: 7`, `commands: 10`, `scanKnobs: 2` unchanged; `settingsRows` 7 → 10, `copyKeys` 505 → 506, `cssLines` 6,418 → 6,423, `srcLines` 50,637 → 50,516.

- **A margin answer that settles below the fold is brought into view** (`src/features/preview/reveal-settled-answer.ts`, `src/App.tsx`, `PageGutter.tsx`). Asked from the margin, the reply card hands over to a gutter note when the answer settles, and that note could land off-screen — the reader saw the question vanish. The view now scrolls the note to the centre once it has stopped moving, only if no card of that answer is already in view (an answer citing two pages has one on each; the nearest is chosen), and never after the reader has scrolled, typed or clicked.
- **The page screenshot setting is gone; the assistant looks for itself** (`src/hooks/useDocAgent.ts`, `src/lib/agent-view-context.ts`, `src/lib/pdf.ts`; `src/lib/agent-send.ts` deleted). "Attach a screenshot of the current page" sent a picture with every question whether or not it was needed; the `look` tool already lets the assistant see a page when it decides to. The toggle, the attachment path and its fallbacks are removed.
- **"Think longer before answering" asks for the most the model offers** (`src/lib/llm.ts`). With thinking on, an OpenAI model gets the highest reasoning effort its catalog entry lists (`high` for current models) instead of `medium`; other providers keep their rules. Off sends nothing.
- **Settings say what they are, and scanned pages are one place** (`src/components/settings/`). The catch-all Advanced row is now **Connection**, holding only provider, key and endpoint, and its caption reads "OpenAI · key saved" instead of a URL. The scan model sits under cloud reading in the Reading group and shows only when pages go to the cloud; the recognised-text cache moved there too (`PageTextCacheRow.tsx`). Cloud reading names its middle step ("Up to 20 pages") and has a caption; "All" is still the whole-document scan, with its confirmation. Thinking is a visible row beside the model, in plain words. The Chinese tool badge reads 工具, no longer clashing with 助手模型. `settingsRows` counts the scan-model and cache rows where they are now drawn.
- **Audits and the live eval** (`scripts/citation-audit.mjs`, `table-audit.mjs`, `claims-audit.mjs`, `eval/live/run.mjs`). The three audits ask from the panel again (a new document opens in the margin), read the run's own citation-check note (v33) instead of next-question feedback, and no longer drive the model review removed in v33; all pass. The live eval counts the citations of an answer that settled into the margin — list-01 read "0 citations" for an answer citing four times.

## [36.0.0] - 2026-12-04

v36, "OpenAI on its own API" — against api.openai.com PageWise now speaks the Responses API with `store: false`, so OpenAI keeps no copy of the conversation and reasoning models can use tools with reasoning on; OpenAI model abilities come from the SDK's catalog; filled forms in non-Latin scripts reach the page text again. No new face, setting, tool or package. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 12`, `tabs: 7`, `commands: 10`, `scanKnobs: 2`, `settingsRows: 7`, `copyKeys: 505`, `cssLines: 6,418` unchanged; `srcLines` 50,512 → 50,637. Not yet confirmed with a live OpenAI call at release time; the request shape is pinned by tests against the SDK.

- **OpenAI runs on the Responses API, with nothing stored** (`src/lib/llm.ts`, `src/lib/agent.ts`). Against api.openai.com the agent, the connection test and every follow-up now use the Responses API with `store: false`: OpenAI keeps no copy of the conversation, and the model's reasoning is carried between steps encrypted instead. On Chat Completions, newer reasoning models refused tools with reasoning on, or dropped the reasoning setting with a warning; both are fixed, each with a test that fails before the change. A custom base URL (a proxy, Azure, a local server) still speaks Chat Completions, as do the other providers and the OpenAI models served there only (`gpt-3.5-turbo-16k`, the audio and search previews).
- **OpenAI model abilities come from the SDK's catalog** (`src/lib/model-capabilities.ts`, `src/lib/llm.ts`). Whether a model reads images, calls tools or reasons is looked up in @ai-sdk/openai's model catalog first, so a model released after this version is recognised without an edit here; the name patterns remain the fallback. The catalog loads with the AI code, not at start-up.
- **What the SDK changed is kept with the answer** (`src/lib/message-metadata.ts`). When the SDK drops or adjusts a setting the model does not take (a temperature, a reasoning effort), its warning is saved in the answer's metadata instead of being lost.
- **Live eval** (`eval/live/run.mjs`). Against OpenAI the harness forwards the app's Responses API requests and reads their streams; other backends and the scripted run point the app at Chat Completions. It finds the reader's ask box again (its placeholder became a suggested question).
- **Filled forms in Chinese and other non-Latin scripts reach the page text again** (`src-tauri/Cargo.toml`, `src-tauri/src/inspect.rs`). A form field's name or value written as a UTF-16 text string — how a non-ASCII form is filled — was decoded as raw bytes, and the value vanished from what the assistant reads and quotes. pdf-inspector 1.27.2 decodes it; a regression test builds such a form and fails on 1.27.1.
- **Dependencies** (`docs/reviews/2026-12-04-pagewise-dependency-review.md`): pdf-inspector 1.27.2 (app and both eval crates), ai 7.1.0 / @ai-sdk/openai 4.0.129 / @ai-sdk/react 4.0.195 (regenerating moves to "submitted" at once), lucide-react 1.87.0; for development jsdom 31, oxc-transform-react 0.156 (the newest @vitejs/plugin-react 6.3.1 accepts; 0.158 fails `npm ci`), playwright 1.65.2.

## [35.0.0] - 2026-12-03

v35, "what the dependencies already do" — 34.0.0's three regressions fixed; three things a reader sees (a cut answer says so, a signed PDF keeps its signature through the evidence export, a page drawn through a zero-area form is OCR'd); and hand-written machinery handed back to the libraries that already provide it (`docs/reviews/2026-12-03-pagewise-v35-next-major-review.md`). No new face, setting, tool or package. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 12`, `tabs: 7`, `commands: 10`, `scanKnobs: 2`, `settingsRows: 7` unchanged; `copyKeys` 506 → 505, `cssLines` 6,422 → 6,418, `srcLines` 50,556 → 50,512.

- **34.0.0's regressions** (`src/lib/llm.ts`, `src/lib/agent-steering.ts`, `src-tauri/`). DeepSeek with thinking on: after a mid-run correction or the citation check's note, the turn's tool-call steps lost `reasoning_content`, which DeepSeek requires — the shim took the note (a plain user message since v33) for the start of the turn. The steering module now remembers the run's notes and the shim skips them. macOS: the window grew by the title bar's height on every launch (window-state 2.5.1, with Tauri 2.13). Windows: F5 and Ctrl+R no longer reload the page and lose the conversation in memory.
- **A cut answer says so** (`src/lib/message-metadata.ts`, `src/components/MessageContent.tsx`). An answer stopped at the output ceiling reads "may be incomplete — Regenerate, or ask it to continue"; until now it read as finished. Why a run stopped is kept with the answer.
- **The evidence PDF keeps the source's bytes** (`src-tauri/src/annotate.rs`). The export is the original file followed by an incremental update with the annotations and the pages they change: a digital signature over the original stays valid for that revision, and the write is the size of the change (a 360 KB file took a 1.1 KB update). Encrypted sources, and files whose cross-reference table had to be rebuilt, are written whole as before.
- **Blank-box pages are OCR'd** (`src-tauri/src/ocr_native.rs`). A page drawn through a form whose `/BBox` has no area rendered blank, so local OCR read nothing from it; the box is widened (pdf-inspector's repair) before rendering.
- **Handed back to the libraries** (`src/components/CitationChip.tsx`, `src/features/preview/LinkLayer.tsx`, `src/lib/pdf.ts`, `src/hooks/`). Citation and link hover cards are Radix HoverCards (delay, grace, Escape, placement and following on scroll were hand-written); a figure or passage is rasterized alone instead of its whole page then cropped (pixel-identical, ~13× smaller canvas for a typical region); two hooks use `useEffectEvent`; dead cache keys removed. Looked at and left, with reasons: the SDK's `pruneMessages` (works on model messages, the history window on UI messages), `<Activity>` (no measured problem; hidden-subtree scroll differs by engine), a Radix ContextMenu (the margin's ask box and notes need the system menu), the copy of cached PDF bytes over IPC (Tauri's response needs an owned buffer), and most render-time refs (event handlers read them; `useEffectEvent` serves effects only).
- **Gates** (`scripts/perf-probe.mjs`, `scripts/ui-shots.mjs`). The answer's frame gate counted the single worst of ~19 frames, so one dropped frame failed 34.0.0's release; it now allows one or two and counts frames over 50 ms separately. `ui:shots` runs again (it waited for a tab that only exists with the panel open) and photographs a citation's hover card.
- **Dependencies**: Tauri 2.13.0 (dialog 2.9.0, window-state 2.5.1, api/cli 2.13.0; wry 0.58.2 and tao 0.38 bring macOS drag-and-drop, IPC-leak and dialog-deadlock fixes and a Windows IME fix), AI SDK 7.0.188 / openai 4.0.128 / react 4.0.193, lucide-react 1.86, Vite 8.4.1.

## [34.0.0] - 2026-12-02

v34, "fixes, and the rail folded away" — six defects in the run, Keep, the evidence round trip, the tools' extraction gate, number boundaries and the margin, each reproduced with a test that fails on 33.0.0; and six changes that add no setting, tool or tab. **Removed: the left icon rail** (its library and settings moved into the header). Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. **`faces` 13 → 12**; `tabs: 7`, `commands: 10`, `scanKnobs: 2`, `settingsRows: 7`, `copyKeys: 506` unchanged; `cssLines` 6,426 → 6,422, `srcLines` 49,788 → 50,556. No new package, setting or agent tool.

- **The run** (`src/lib/agent.ts`, `src/lib/pagewise-chat-transport.ts`). A correction — the reader's mid-run words or the citation check — that arrives after the read budget is spent gets a bounded allowance (`CORRECTION_READ_TOKENS`, once per correction) to reread and to `record`/`show`, instead of a forced answer. Every answer step of a run is checked, so a steered answer after a clean one is no longer skipped; still at most one correction per run. The scan-limit hint names the real controls.
- **One Keep, one rule** (`src/lib/keep-answer.ts`). The panel's Keep, the margin card's and "Keep the latest answer" anchor to the same pages — cited, read, or looked at — and the margin card's Kept state follows the record (a Keep in the panel, a delete in the Record).
- **The evidence round trip** (`src/lib/evidence-roundtrip.ts`). A restored highlight on a Chinese OCR page reads "合同金额", not "合 同 金 额".
- **The tools** (`src/lib/agent-tools/tools/`). `record` and `show` wait for a document's first extraction like the other four; `look` at a box drawn on an image sends the box, not the whole image.
- **Numbers** (`src/lib/struck-runs.ts`, `src/lib/ocr/ocr-native.ts`). A struck-out `5%` is taken out without touching the `-5%` beside it; a chart's `5%`, `500` or `10%` is no longer dropped as already on the page because the text says `2.5%`, `1,500` or `-10%`.
- **The margin** (`src/App.tsx`, `src/hooks/useChatSend.ts`). A streaming answer keeps its reply card when its first sentence cites the page in view. The margin asks through the session's own send, so the closed panel is no longer mounted (and re-rendered per token) for its sake.
- **The window** (`src/components/WorkspaceHeader.tsx`, `src-tauri/src/lib.rs`, `src-tauri/src/app_menu.rs`). The file name opens the library; ⋯ ends with Settings; the welcome screen has Settings in its corner. On macOS the title bar is folded into the header (traffic lights over it, the header drags the window) and there is a native menu bar — PageWise, File, Edit, View, Go, Window — running the commands the app already has. The window title names the open document.
- **Reading** (`src/features/preview/`). Right-click on the page: Ask, Mark, Copy and Copy with citation on a selection; Mark a region, Fit width and Search elsewhere. Mark is silent — no note card takes the focus; press N right after, or click the mark, to write one. Space and Shift+Space page through the document; following a citation or an outline entry hands the keyboard back to the page. Double-click where there is no word (or Alt+double-click) switches fit width and fit page. Back sits beside the page number. A citation chip whose page is off screen shows its passage in the hover card.
- **Asking about what is kept** (`src/features/preview/PageGutter.tsx`, `src/lib/agent.ts`). A finding's card in the margin column and a mark's note card offer "Ask or correct…", which starts a question naming the entry's handle and page, so the answer can correct it with `record (replaces)`. A boxed region is attached to the question as an image on a model that sees, instead of the first step being a `look` for it.

## [33.0.0] - 2026-12-01

v33, "the agent, native" — the assistant's loop, tools and checks rebuilt so the model decides strategy and the app supplies capabilities, verification and the reader's view; the hand-built machinery that second-guessed the model is gone. **Removed: follow-the-agent (and its Settings row), the separate LLM claim review and its Review command, the word-list polarity and strikethrough checks, the run-plan strip and step counter.** Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 13`, `tabs: 7`, `commands: 10`, `scanKnobs: 2` unchanged; **`settingsRows` 8 → 7**, `copyKeys` 523 → 506, `cssLines` 6,486 → 6,426, `srcLines` 53,271 → 49,788.

- **The loop** (`src/lib/agent.ts`, `src/lib/agent-steering.ts`). Talking to a run while it works uses the AI SDK's own steering: the reader's words reach the next step as their own message, are recorded in the answer where the run took them ("You said"), keep a finished answer going for another step, and come back to the input if the run never took them; Regenerate and the chat export keep them. No keyword regex decides "whole document"; every step runs at the configured reasoning effort, the planning step included; pages read in a run stay whole until two fifths of the model's context is used (a 200k model kept ~18k tokens of them, now 80k), counted in tokens so Chinese and English are measured alike.
- **Six tools** (`src/lib/agent-tools/`). `read` (pages, a printed label or a section, each page as data with a `next` cursor and the budget as numbers), `search` (hits tagged text / note / mark / record), `outline`, `look` (a model that sees gets the image itself; otherwise the vision model describes it), `show` (the assistant turns the reader's view and highlights the passage it means — replacing follow-the-agent) and `record` (adds or, with `replaces`, corrects an entry). They replace eight tools whose results carried instructions instead of facts, an "already returned" rule that refused re-reads, an unmatched page label read as page 1, and a figure request swapped for the whole page.
- **Citations checked in the run** (`src/lib/run-citation-check.ts`). When an answer ends with quotes that are not on their pages, a page past the end, or a figure its quote does not state, the same run gets one step to correct it — shown as "Citation check", never as the reader. Checking is deterministic: the second LLM's review, the English/Chinese word-list polarity and strikethrough judgements and the next-question feedback are removed. A struck-out figure now counts as evidence for the number check (the page is marked as carrying deletions and the model is told what they mean).
- **One progress surface** (`src/components/MessageContent.tsx`, `src/hooks/useDocAgent.ts`). The tool steps are the run's record; the margin's status line is read from the step in flight. The progress event bus, the plan strip and the step counter are gone; each tool group shows its own time; send-time repairs no longer rewrite the conversation on screen.
- **Compatibility**: earlier conversations load and continue; answers saved before 33.0 show no pages-read trail or whole-answer Keep, since their reads used the retired tools.

## [32.0.0] - 2026-12-01

v32, "closing the loop, with less" — the "PDF with evidence" export comes back as the reader's work when opened again, one Keep saves an answer wherever it was asked, the assistant can no longer write what it cannot trace to the page, and features outside the read–ask–keep loop are removed. **Removed: web search, the token-usage line and the "Export report" palette command.** Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 13`, `tabs: 7`, `scanKnobs: 2`, `settingsRows: 8` unchanged; **`commands` 12 → 10**, `copyKeys` 558 → 523, `cssLines` 6,606 → 6,486, `srcLines` 53,538 → 53,271.

- **The evidence PDF round trip** (`src/lib/evidence-roundtrip.ts`, `src/lib/pdf-annotations.ts`, `src/lib/export-annotated.ts`, `src/lib/pdf.ts`). The export's highlights and boxes, opened again by the reader or by a colleague they sent it to, come back as marks with their notes — clickable, searchable and read by the assistant — instead of dead paint. A restore happens once, all or nothing, only into a document with no work of its own, and only after its marks are on disk; the export's baked copies are no longer painted under the marks, so deleting one removes it from the page. Each file keeps its own record: a second copy of the same export restores into its own. Annotations by others stay notes.
- **One Keep** (`src/lib/keep-answer.ts`, `src/features/preview/MarginAsk.tsx`, `src/components/MessageAssistantFooter.tsx`). Keep saves an answer to the record from the chat and from the margin alike: its verified sentences, each with its page's words, as the reader's findings, or else the whole answer on the pages it cites. The separate "Keep the whole answer" item is gone.
- **The assistant's guardrails** (`src/lib/agent-tools/finding-gate.ts`, `src/lib/agent-tools/tools/`, `src/lib/finding-store.ts`). The assistant cannot record a finding whose evidence is not on the cited page, or that cites a text page with no evidence at all; it cannot revise a finding the reader wrote or confirmed; nothing is written into a document closed or changed while it worked. Its search also reads the reader's marks and record.
- **Less to learn** (`src/features/preview/PreviewPane.tsx`, `src/hooks/useAppCommands.ts`, `src/components/Composer.tsx`, `src/lib/llm.ts`). Web search and its sources are removed — answers come from the document. The per-answer token-usage line is removed. The selection popover is Ask and Mark (Mark opens its note; Cite stays on ⇧⌘C). The command palette drops page navigation, theme and language (each has its own control) and gains Record and Keep latest answer; one export entry remains.

## [31.5.0] - 2026-12-01

v31.5, a third review of 31.4 for bugs: each one below was reproduced with a test that fails on 31.4.0 before it was fixed. Platforms unchanged. `faces: 13`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`, `cssLines: 6,606` unchanged; `copyKeys` 557 → 558 (a moved or deleted recent file is said so), `srcLines` 53,325 → 53,538.

- **Scans and OCR** (`src/lib/finding-anchors.ts`, `src/lib/index-store.ts`, `src/lib/ocr/`, `src/document/index-queue.ts`). A scanned page whose text layer is only a stamp ("Page 3 of 10") had citations judged against the stamp — "not on the page" for a correct quote — and no selectable OCR layer: the OCR words now stand in for it. A file only touched or synced keeps the pages already read by the vision model instead of billing them again. A reload keeps OCR read in its last seconds. Re-index in a mixed document re-reads the vision pages. A Chinese/English OCR line keeps its printed spacing, so "使用API接口" is found. The reading line names the page and the pass ("Reading page 122 (3 of 50)") and stops saying pages are left once they are read.
- **Settings and errors** (`src/components/settings/`, `src/lib/llm.ts`, `src/lib/llm-errors.ts`, `src/lib/open-error.ts`). A half-typed API key is no longer saved and wiped while typing; Test and requests use the trimmed key. A base URL pasted with `/chat/completions`, or Ollama without `/v1`, is normalised. An OpenRouter error mid-answer is reported instead of silently cutting the answer short; a mid-stream 429 reads as rate-limited. Error notices follow a change of language. A recent file that was moved or deleted is said so, in the app's language.
- **The assistant** (`src/hooks/useDocAgent.ts`, `src/lib/agent-tools/`, `src/lib/section-range.ts`, `src/lib/pdf.ts`). The outline, section and figure tools wait for a large document's extraction instead of reporting it empty. Books with over 100 bookmarks keep every chapter (up to 1,000, whole levels kept). Repeated headings ("Exercises" in every chapter) can each be read; a section includes its tail on the page where the next begins; "Statistical Methods section" finds "Statistical Methods". Stop pressed right after Send stops the answer. The command palette's arrow keys follow the rows as drawn.

## [31.4.0] - 2026-12-01

v31.4, a second review of 31.3 for bugs: each one below was reproduced with a test that fails on 31.3.0 before it was fixed. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 13`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`, `copyKeys: 557`, `cssLines: 6,606` unchanged; `srcLines` 53,194 → 53,325 for the fixes below.

- **"Ask about this" quoted run-together LaTeX** (`src-tauri/src/inspect.rs`, `src/features/preview/region-quote.ts`). TeX's text fonts count as math fonts to the formula reader, so prose came back as `$However,thesesystemsdeliverbatches…$` — and still did after a first fix whenever the line carried a footnote or citation mark (`n^a`). Prose is told from a formula by the math reader's signature — the region's words glued together (`thesesystems`), or two lines run into one — never by a word list: `L_{total}`, `Var(X)` and `ABC + DEF` stay formulas. Applied in the extractor and again where it is quoted. Also: a boxed region no longer quotes `<sup>` markup; a later ask is never replaced by an earlier one that resolved last; a selection across pages keeps each page's own words (a scan page's no longer vanish, "$4.2 billion" is not a formula); the 500-character cap no longer splits a surrogate pair.
- **Citations** (`src/lib/citations.ts`, `src/lib/remark-citations.ts`, `src/lib/quote-locate.ts`). A citation after the full stop is checked against its own sentence, not the next; one after an abbreviation ("Acme Inc.〔…〕, revenue rose") keeps the rest of the sentence. An elided quote with a short part ("… net 30") is found. A marker whose quote holds a URL, an email or `code` renders as a chip; ordinary 〔…〕 around Markdown is left alone.
- **Search** (`src/lib/document-search.ts`, `src/lib/agent-tools/`). `Seller’s`, `non‑compete` and `2019–2020` are found as typed. The assistant's search for "AI" no longer matches "maintain" (but still finds "本公司的AI"); several terms are taken in turn; the document map lists every unindexed page; `read_pdf_page` by an unmatched label says so.
- **The reader's record and exports** (`src/lib/finding-store.ts`, `src/lib/mark-store.ts`, `src/lib/export-*.ts`). The assistant noting a struck finding no longer revives it. "Mark deleted" Undo restores that mark, and does nothing once its document has closed. The brief's numbers match its evidence; the Chinese brief no longer says "(sheet N)"; a mark's multi-paragraph note stays in its item; the chat export is in the app's language. Marks on a file only touched or copied stay in the annotated export — each mark records the content it was drawn on, so marks from before an edit stay stale.
- **Extraction** (`src-tauri/src/inspect.rs`). Two LaTeX/IEEE columns 10–14 pt apart are read one after the other (quotes across two lines of a column: 44 of 88 failed, now 0). TeX accents set over their letter read "Montréal", not "Montr´eal". A page whose text mostly runs sideways places its highlights, links and figures on the page.
- **The assistant's run** (`src/hooks/useDocAgent.ts`, `src/lib/llm-errors.ts`, `src/lib/agent-steer.ts`, `src/lib/settings.ts`). A model that rejects the page screenshot is retried without it — once, with the question once — and Retry honours the setting turned off since. A run cut off by its deadline says so. A model id with stray whitespace is trimmed. One run takes at most four corrections.

## [31.3.0] - 2026-11-30

v31.3, a review of 31.2 for bugs: each one below was reproduced with a test that fails on 31.2.0 before it was fixed. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 13`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`, `copyKeys: 557`, `cssLines: 6,606` unchanged; `srcLines` within its 53,194 budget. **Document fingerprints change** (below): stored work is found by path, a renamed or moved document does not follow its old record, and scans are read once more.

- **"Ask about this" quoted garble** (`src-tauri/src/inspect.rs`). The region reader also found "tables" in prose — an invented `Field | Value` header, justified lines split into word columns, two columns of a paper spliced together — and the quote preferred them over the selected words (21 of 308 line regions on the corpus). A region's table is now kept only when it has its own header, full rows of short cells with figures, and exactly the region's characters; over 610 corpus regions, the 2 genuine tables are kept.
- **Selections** (`src/features/preview/`). A selection across a page break marked the whole next page, quoted the whole page and put the page number in the quote; a fully selected line was drawn twice. Rects and text now come from the text layers' own nodes, with a space where lines and pages meet. While boxing a region, Escape no longer swallows a dialog's, a popover's, the search bar's or a field's.
- **The assistant** (`src/hooks/useDocAgent.ts`, `src/lib/active-selection.ts`). The error notice's × now clears the error; a question torn down by a reload no longer comes back into the composer to be sent twice; a quoted passage goes only with the question that still quotes it.
- **The reader's work** (`src/lib/file-identity.ts`, `src/session/useWorkbench.ts`, `src/lib/ocr/ocr-service.ts`, `src-tauri/src/doc_check.rs`). Opening an old copy no longer takes the original's marks, findings and chat when the original was edited since: a record follows a file only when the original is gone. An empty conversation is never saved over one that failed to read. OCR read from the old file during a reload is dropped. A document is fingerprinted by its whole content, so a same-size edit in the middle (a redaction) no longer keeps serving the old version's words — 82 ms for 256 MiB. Unlocking another password-protected document opens it at its own page; the file-changed toast reloads only the document it was about.
- **Search** (`src/features/preview/search-highlight.ts`). The highlighted occurrence is the hit stepped to: matches wrapped across a line, hits past the 60th on a page and runs on /Rotate 90 pages no longer land elsewhere.

## [31.2.0] - 2026-11-30

v31.2, a defect pass on 31.1 with minimal additions: every finding was first reproduced against 31.1.0 with a failing test, then fixed or declined. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. `faces: 13`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`, `copyKeys: 557` and `cssLines: 6,606` unchanged; `srcLines` 53,157 → 53,194 for the Living Margin behaviours below.

- **Citation checks** (`src/lib/strikethrough-check.ts`, `src/lib/polarity-check.ts`). A struck number or word counts only as a whole one: `<s>50万元</s> 150万元` and "20 days / 120 days" are no longer flagged when the sentence states the active value, and a struck `5%` or "cap" leaves the passage even beside `25%` or "capital". A revision that took out several words ("may assign or sublet" → "can sublet") is stated by any of them the revision did not put back, unless the sentence negates it ("may not assign") or only shares its modal ("may occupy"). A bound in a Chinese claim (不超过, 不低于, 不足 N, 未超过) no longer stands in for a skipped 不得; 不良, 无锡 and 没收 are not negations, 无偿 still is.
- **OCR** (`src/lib/ocr/ocr-native.ts`, `src/lib/ocr/ocr-store.ts`, `src/features/preview/region-snapshot.ts`). Text inside figures is dropped only when the text layer has it as whole words, so "API", "5%", "Net" and "2024" are no longer lost to "capital", "25%", "network" and "20245"; figures read by 31.1 are read again, and their confidence is calibrated like a scan's. A box drawn over an image on a text page takes the words already read there, else reads the region when it lies on a figure (never a blank margin, never with local OCR off). The OCR cache keeps only its live sections; tesseract's and older native sections are dropped on the next write.
- **Images** (`src/features/preview/`, `src/lib/pdf.ts`, `src-tauri/tauri.conf.json`). A reloaded image shows the new file, not the bitmap the WebView cached. Followed citations, selected marks and findings scroll into view on an image. Mark and Cite work on an image's OCR words and on a boxed region; Note stays with PDF pages, whose margin holds its editor. PNG, JPEG and WebP are offered as file associations (Viewer, Alternate rank: never the default viewer).
- **Living Margin** (`src/App.tsx`, `src/features/preview/MarginAsk.tsx`, `src/session/useWorkbench.ts`, `src/hooks/useDraftSeed.ts`). `/` asks in the margin; `/`, ⌘L and "Show in chat" open the panel for now without overriding the default, so only the toggle is remembered. The margin's answer streams as it is written. An empty conversation prompts with this page's first suggested question; the input grows to three lines and Enter sends. A red citation chip in the margin offers search and ask-again, into the margin's own input. "Ask about this" never rewrites a sentence of the reader's that happens to hold an earlier quote. ⌘F looks for a short single-line selection.
- **Engineering**: the perf, audit and screenshot probes find the ask input by its accessible name rather than its placeholder.

## [31.1.0] - 2026-11-29

v31.1, "single-pass hardening" — a hardening and polish pass on v31 that ships as a minor version at the maintainer's request (the v23 rule would make a new round 32.0.0). Citation checks stop flagging honest revisions and Chinese elisions, scanned Chinese lines highlight only the quote, the collapsed panel's dock is gone, and the margin answer keeps its structure. Platforms unchanged: macOS 14+ on Apple Silicon, Windows x64, Linux x64. **`faces` 14 → 13** (AgentDock removed); `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8` unchanged; `copyKeys` 560 → 557, `cssLines` 6,692 → 6,606, `srcLines` 53,223 → 53,157.

- **Citation checks** (`src/lib/strikethrough-check.ts`, `src/lib/polarity-check.ts`, `src/lib/quote-locate.ts`, `src/lib/citation-check.ts`, `src/lib/finding-anchors.ts`). A prefix negation is never read as its positive base: "non-refundable" is not "refundable" and 不可退还 is not 可退还, so an honest claim stating the negated replacement is no longer flagged as `~~refundable~~`, and the struck positive is taken out of the passage. A claim stating a redline's replacement wording is not flagged for a topic word the revision only dropped ("Notice of termination" → "Notice"), while a duty it deleted outright still counts. Chinese elisions are judged by genuine negations, not negation characters: 解除合同, 扣除, 免除, 不可抗力, 无形资产, 不动产, 非经常性损益, 未尽事宜 and bounds such as 不超过 / 不足三十日 no longer raise "check the page", 不足以 still does, and 无需 / 没有 / 并未 / 不承担 count as the claim's own negation (a bare 无 in 无锡 does not). The bound and deadline checks now read 不大于, 不小于, 未超过, 不足 N, 未满, 不晚于, 不迟于 and 不早于. Every elided occurrence on a page is tried with its own gap, so "shall … pay" finds "shall promptly pay" past an earlier "shall not pay"; a cross-page quote opening or closing on "…" is located. Evals unchanged: 0 of 32 elided negations missed, 0 honest flagged; 0/2,112 altered quotes located.
- **OCR** (`src/lib/ocr/ocr-native.ts`, `src/lib/ocr/ocr-service.ts`, `src/lib/ocr/figure-text.ts`, `src/lib/ocr/ocr-store.ts`). A space-free Chinese scan line becomes one box per character, so a 6-character quote lights 6 characters, not the 336-pt line; narrow table columns are no longer merged — scanned table cells read into their cell **64.5% → 86.3%** with no extra false tables. Pages and figure text cached by 31.0 are read again under the new layout. Figure text is tied to the snapshot it was read from and is dropped on a recompile. A region drawn on a scan shows its box and action bar at once while it is read; region and figure reads go through the same one-engine queue as pages (a region first, figures behind the sweep), and any reading that stalls turns the engine off instead of blocking the queue.
- **Reading surface** (`src/App.tsx`, `src/session/useWorkbench.ts`, `src/features/preview/`). The collapsed panel's dock is removed (the header toggle, ⌘\, `/`, ⌘L and the margin ask bar remain), and on first launch the panel opens only for a document with a saved conversation. "Ask about this" replaces its unsent quote instead of piling quotes up. The margin's answer renders as Markdown with live, clickable citation chips and page links. A standalone image reads like a page: zoom (Fit Page fits the viewer's real width and height), a selectable OCR text layer, Ask about this, and search and citation highlights that scroll into view.
- **Small fixes**: the export dialog says there is nothing to mark for an empty PDF instead of "PDF only"; the update offer is recorded only when the reader clicks or dismisses it, so a toast missed before quitting comes back; ⌘G / ⇧⌘G keep stepping through search hits after Escape hides the bar.
- **Engineering**: the release job requires every platform build to succeed (31.0.0 was first published without Linux); the Codex gate skips fork pull requests it cannot read; the release workflow's OCR-runtime check no longer fails on SIGPIPE; the live evaluation parses any OpenAI-style stream and reports a reply with no finish reason instead of waiting out its timeout (GitHub Models answers every request with `OK`, so the v31 live runs recorded nothing — see the v31 review, §6); `docs/SECURITY.md` lists the daily update check and describes grants and per-document storage; six exports no code used were removed.

## [31.0.0] - 2026-11-29

v31, "local OCR in Rust, honest citations, and a hot reload that holds" — scanned pages read by PP-OCRv6 in the app's own process, the citation checker stops flagging honest answers, and the document lifecycle survives recompiles and failed reloads. **Platform change: macOS now needs Apple Silicon and macOS 14** (the OCR runtime has no Intel build). Surface counts unchanged except two notices (`faces: 14`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`, `copyKeys: 560`); `srcLines` 53,223, 444 over v30's budget, recorded rather than hidden (see the v31 review).

- **Native OCR replaces tesseract.js** (`src-tauri/src/ocr_native.rs`, `src/lib/ocr/`, `scripts/fetch-ocr-runtime.mjs`, `src-tauri/tauri.*.conf.json`). PDFium renders the snapshot already read for the document and PP-OCRv6 Small on ONNX Runtime 1.28 reads it, one model for English and Chinese, at 300 dpi. On the evaluation corpus quotes are located on scans **98.8%** of the time against tesseract's 87.5% (Chinese 98.9% vs 88.0%, tables 98.4% vs 71.7%, two-column 100% vs 90.5%), `/Rotate 90/180/270` scans read as well as upright ones, and a page read upside down is turned until it reads. Scanned tables come back as Markdown tables; text inside figures on text-layer pages becomes searchable and quotable; a region drawn on a scan is read on its own at 400 dpi; a page read poorly goes to vision on Auto, and a citation on it that disagrees with the claim is "unconfirmed", not a mismatch. The runtime, models and their licenses ship in every installer, each fetched and pinned by SHA-256 at build time (`npm run ocr:fetch`), about 32–38 MB compressed per platform; tesseract, its 14 MB of assets and the OCR language setting are gone.
- **Citation checks that believe honest answers** (`src/lib/strikethrough-check.ts`, `src/lib/quantities.ts`, `src/lib/quote-locate.ts`, `src/lib/polarity-check.ts`, `src/lib/citation-check.ts`). Quotes on revised pages check out whether they include, mark or omit the struck text (false alarms 66/66 → 0, the struck value stated as fact still caught 44/44); "Operating loss was $1.2 million" matches `($1,200,000)` (37/37 → 0 false alarms; `-3.2%` written `+3.2%` still caught); an ellipsis that skips a "not" or a number is no longer a clean find (missed 30/32 → 0/32); "shall not be required to reimburse" and three-letter verbs are read; `10:00 a.m.`/`10 a.m.`, Q3/"third quarter" and `EUR 1 000` agree; the model review reads the passage matched to the sentence; elided quotes locate at 98.9% (paper-en 89.1% → 95.7%, mpl-2.0 90.6% → 100%).
- **Hot reload and document lifecycle** (`src/session/useWorkbench.ts`, `src/lib/doc-cache.ts`, `src/lib/pdf.ts`, `src/document/index-queue.ts`, `src-tauri/src/inspect.rs`, `src-tauri/src/lib.rs`). A recompile replaces the page text the assistant and search read (it used to keep the old version); the watcher follows the snapshot actually parsed; bytes are cached only under their own stamp; pdf.js reads the snapshot being staged; a failed reload restores reading, reviews, OCR and the render; a page read that outlives a reload is not written into the new version; a recompile that loses pages keeps the reader at the end; background reading no longer moves the reader off a search hit.
- **Assistant and records**: a kept finding struck and kept again keeps its new body across a restart; a steer in the last steps or before the run starts no longer ends a turn without an answer; over-budget page reads are compacted in history; "140153 tokens" is no longer reported as an invalid API key; closing the window with work unsaved says so first; exports of an unlocked PDF say the copy is not password-protected.
- **Check for updates**: once a day, one request to GitHub's latest release; a newer version is offered once, linking to its release page. No in-app installer.
- **Engineering**: a `codex-review` commit status and release gate (`scripts/codex-gate.mjs`, `.github/workflows/codex-gate.yml`) — a release now needs the Codex review of its pull request's final commit completed with every thread resolved; CI runs the native OCR engine's tests and the OCR evaluation with the real runtime; dependencies upgraded (AI SDK 7.0.184, Vite 8.4, Vitest 5.1.2, pdf-inspector 1.27.1); third-party notices ship with the app. Tauri 2.13 waits for its dialog plugin.

## [30.1.0] - 2026-11-28

v30.1, "reliability & entailment hardening" — six audit findings verified against the code and fixed, each pinned by a regression test that fails on 30.0.0, with **zero surface bloat** (`faces: 14`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`, `copyKeys: 557`, `cssLines: 6757`; `srcLines` +66 for the three new mechanisms below).

- **Hot-reload never re-pins the pre-reload snapshot** (`src/lib/load-document.ts`, `src/session/useWorkbench.ts`, `src/features/preview/PageScroller.tsx`). A silent hot-reload cleared citation checks and finding anchors *before* `loadDocument`, while the chat stayed mounted and `docCache` still held the old stamp, so chips re-checked against the old `expectedStamp` and cached pre-reload `located` results. `commitLoadedDocument` now forgets checks and anchors whenever it replaces a cached document's stamp (the one moment certain to follow every such read), and `PageScroller` re-seeds and re-measures page sizes on `doc.stamp`, so a recompile that changes geometry but not page count is redrawn at the new size.
- **Upright OCR layout on `/Rotate 90/180/270` scans** (`src/lib/ocr/ocr-result.ts`). Line splitting, gutter and two-column detection, band sorting, pipe-table row merging, paragraph gaps and hyphen rejoin ran in PDF user space, where a rotated scan's visual lines are vertical (one `Line 1 | Line 2 | …` pipe row per page) or upside down (a paragraph break on every line). Layout now runs in the upright pixel frame scaled to points — a pure translation of the old frame on unrotated pages, so `eval/ocr.eval.ts` is unchanged — while emitted runs keep their exact PDF-space `rect`s.
- **Byte-identical copies no longer steal the original's record** (`src/lib/file-identity.ts`, `src/lib/json-store.ts`, `src/chat/persist.ts`). Marks, findings and chat followed a fingerprint match to a new path as a rename even when the old file still existed (a duplicated template, a second download), emptying the original. Re-keying now happens only when the old path no longer holds that fingerprint (`identityStillAt`, injectable as `stillAt`); a copy opens fresh and never shares the original's chat sidecar.
- **Redline-safe entailment** (`src/lib/strikethrough-check.ts`, `src/lib/citation-check.ts`, `src/lib/finding-anchors.ts`, `eval/entailment.eval.ts`). Struck-out text (`<s>…</s>`, `~~…~~`, single-occurrence `/StrikeOut`) is taken out of the passage before numbers and polarity are read, so a deleted figure cannot vouch for a claim and a deleted `可以转让` cannot neutralise an active `不得转让`; a co-citation that itself cites struck-out text no longer pools into its siblings; and elided quotes are judged piece by piece, so `25% … 合同生效` beside `<s>5%</s>` is not flagged. The entailment eval now runs co-citations through the production `withClaim` sibling pool and isolates each case's document; three adversarial/honest pairs added (**100%** caught, **0** false alarms).
- **`>1,000`-page single-page fast path restored** (`src-tauri/src/inspect.rs`). The front end always pins `expectedStamp`, which sent every large-document request down an uncoalesced whole-document extraction without two-column ordering. Large documents now extract only the requested page from the snapshot bytes (`extract_text_with_positions_mem_pages`), apply `reorder_two_column_blocks`, and cache per page.
- **Abbreviations no longer split `.cite-claim`** (`src/lib/remark-citations.ts`). The claim span now skips `Sec.`, `Art.`, `Dr.`, `e.g.` stops via `isAbbreviationStop`, matching `claimBefore`.

## [30.0.0] - 2026-11-23

v30, "silent live document hot-reload, in-place internal link peek, entailment 2.5 co-citation pooling, sidecar chat persistence, and zero-motion bundle diet" — full-stack native reliability, verification precision, agent cache efficiency, and fluid reading craft with **zero surface bloat** (`faces: 14`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`, `copyKeys: 557`).

- **Zero-flash live PDF hot-reload, single-flight 2-LRU native cache & stamp-locked safety** (`src-tauri/src/file_watch.rs`, `src-tauri/src/doc_check.rs`, `src-tauri/src/inspect.rs`, `src-tauri/src/annotate.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/store_io.rs`, `src-tauri/src/secrets.rs`, `src/session/useWorkbench.ts`, `src/lib/load-document.ts`, `src/lib/pdf.ts`, `src/lib/export-annotated.ts`). Added a zero-dependency `Condvar`-parked `ActiveFileWatch` (`0%` CPU when closed; `850 ms` metadata poll + `300 ms` quiet window + `%%EOF` completeness check when open) that emits `"pagewise://document-modified"` after external LaTeX/Typst/editor recompiles finish on disk. When idle, `useWorkbench` silently hot-reloads the document in place without flashing `<LoadingOverlay>`, preserving page, scroll offset, and zoom; if an AI stream is active, `expectedStamp` snapshot locking across `page_text_items_cmd`, `extract_region_cmd`, and `export_annotated_pdf` prevents split-brain coordinate drift and defers the reload until streaming finishes. Upgraded `ACTIVE_PDF` to a 2-slot LRU behind single-flight `LOADING_PDF` coalescing, fixed `/Rotate 90/270` portrait-stream highlight overshoot (`+84.1 pt`) and streamed `doc.save_to` via `BufWriter<File>` with Windows `PermissionDenied` rename backoff, stripped `< 16 pt × 16 pt` decorative icons and duplicate/merged table summary rows in `inspect.rs`, serialized per-file `store_io` writes, and added self-healing `api-keys.vault.bak` recovery in `secrets.rs`.
- **Internal link Reference Peek, exact jump-back & Zen Living Margin** (`src/features/preview/LinkLayer.tsx`, `src/features/preview/PageScroller.tsx`, `src/features/preview/PreviewPane.tsx`, `src/features/preview/PageGutter.tsx`, `src/components/CitationChip.tsx`, `src/App.tsx`, `src/styles/app/03-preview-pane.css`, `src/styles/app/11-pdf-layers.css`). Hovering internal `#page=N` links for `240 ms` opens an in-place `.link-peek-card` showing the target page, section heading, cached JPEG thumbnail (`8`-entry LRU), and passage preview before jumping, while `PageScroller` restores `exact` `topFraction` offsets on `Alt+←` jump-back. Restored Living Margin cards and floating Ask replies in **Zen** (`⌘⇧F`) without clobbering panel state, switched `Alt` crosshair feedback to zero-re-render `data-alt-ready`, pinned *"Ask about this"* draft selections across DOM clears, dismissed citation/link hover cards on scroll or unmount, and preserved natural colors on standalone photos under Night and Paper themes.
- **Entailment 2.5: verified co-citation pooling, clause-scoped polarity, 2-char redlines & multi-column OCR** (`src/lib/quantities.ts`, `src/lib/polarity-check.ts`, `src/lib/strikethrough-check.ts`, `src/lib/answer-tables.ts`, `src/lib/citation-check.ts`, `src/lib/remark-citations.ts`, `src/lib/answer-sentences.ts`, `src/lib/quote-locate.ts`, `src/lib/ranked-search.ts`, `src/lib/ocr/ocr-result.ts`, `src/lib/ocr/ocr-service.ts`, `src/lib/finding-anchors.ts`). Multiple citations supporting the same clause or table row now pool their verified passages before checking `unstatedQuantities`, eliminating false warnings on multi-page syntheses while still catching unlocated or tampered numbers (**130 / 130 = 100%** changed numbers caught, **0%** false alarms; **100%** precision/recall across all 7 categories in `eval/entailment.eval.ts`). Added parenthesized accounting negatives (`(12.5%)`, `($1,200)`) without misreading legal `thirty-six (36)`, `YYYY.MM.DD` / `MM/DD/YYYY` dates, `Table`/`Figure`/`图`/`表` label stripping, clause-scoped `except`/`unless`/`但…除外` exception stripping with conditional-permission preservation, 2-character redline detection (`<s>5%</s>`, `<s>甲方</s>`), cross-page `secondPage` strikethrough checks, wide-gap two-column row-wrap quote location (**99.6%** verbatim location, **100.0%** `621 / 621` PDF highlight coverage), scan speck filtering + vertical two-column & pipe-table OCR reconstruction (**90.5%** two-column, **71.7%** tables), and `1.2×` section-heading BM25 boost (**36 / 36 = 100%** top-3 recall).
- **Agent prompt-cache repairs, sidecar chat stores & `-142.8 KB` zero-motion bundle diet** (`src/lib/llm.ts`, `src/lib/agent.ts`, `src/lib/agent-tools/tools/document-outline.ts`, `src/lib/agent-tools/tools/read-page.ts`, `src/lib/agent-tools/tools/read-figure.ts`, `src/lib/read-figure.ts`, `src/lib/image-transcode.ts`, `src/lib/compact-run-messages.ts`, `src/lib/prune-chat-history.ts`, `src/lib/agent-tool-repair.ts`, `src/lib/agent-view-context.ts`, `src/chat/persist.ts`, `src/components/RecordPanel.tsx`, `src/components/MessageContent.tsx`, `package.json`, `vite.config.ts`, `scripts/check-bundle.mjs`). Fixed Anthropic/Gemini `cache_control` breakpoint placement on empty text blocks and system prompts, trimmed `-245 B` from the cached prompt/tool prefix, freed all pages of compacted batch `read_pdf_page({ pages })` calls for verbatim re-reading while keeping per-page digests, added `read_pdf_page` `offset` pagination and user-boxed `pdfRect` figure cropping (`1,568 px` cap, `< 56 pt` corner-logo skip), externalized chat transcripts into per-conversation `chats/<uuid>.json` sidecars to eliminate `O(N)` full-history rewrites, decoupled `MessageContent` from runtime `ai-sdk` imports, and replaced `motion` with a zero-dependency Web Animations `<AnimatedList>` (**-142.8 KB** minified).

## [29.0.0] - 2026-11-22

v29, "zero-waterfall instant open, agent-native batch tools & closed-loop self-correction, bidirectional evidence hover, and fluid reader ergonomics" — a full-stack leap in speed, agent intelligence, usability, interaction craft, and visual elegance with **zero surface bloat** (`faces: 14`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`).

- **Blazing speed: parallel Rust extraction, zero-flash staging canvas & instant document shell** (`src-tauri/src/inspect.rs`, `src-tauri/Cargo.toml`, `eval/extract/Cargo.toml`, `src/lib/pdf.ts`, `src/lib/load-document.ts`, `src/session/useWorkbench.ts`, `src/features/preview/PageScroller.tsx`, `src/features/preview/PageSlot.tsx`, `src/document/index-queue.ts`, `src/lib/ocr/ocr-engine.ts`, `src/lib/ocr/ocr-service.ts`, `src/lib/document-search.ts`). Eliminated quadratic $O(|links| \times |runs|)$ link-context scans and duplicate two-column rediscovery in `inspect.rs`, parallelized per-page Markdown cleaning across CPU cores with `rayon`, and cached all page positions in one pass on unlocked `>1,000`-page encrypted PDFs. Pipelined `requireGrantedPath` + `preflightDocument`, parallelized `openDocument` with Page 1 viewport sizing, outline, and page labels (`onFastShell`), seeded `PageScroller` with initial page dimensions to eliminate `scale = 1 → fit` double renders, added bounded LRU `getPageGeometry` caching + zero-flash double-buffered `<canvas>` staging + idle directional neighbor pre-rasterization + 200 ms GPU scale freeze on panel toggle, switched Tesseract WASM input from 15 MB lossless PNG to fast `image/jpeg` (`0.9` quality with `user_defined_dpi`) while reserving a foreground OCR worker slot, and added an ASCII fast-path + pre-allocated `Int32Array` map in `foldWithMap` plus Incremental `O(delta)` word segmentation in `useStreamingReveal`.
- **Agent-native batch tools, live selection context & inline verification feedback** (`src/lib/active-selection.ts`, `src/lib/agent-view-context.ts`, `src/lib/agent-tools/tools/read-page.ts`, `src/lib/agent-tools/tools/read-section.ts`, `src/lib/agent-tools/tools/read-figure.ts`, `src/lib/agent-tools/tools/search.ts`, `src/lib/agent-tools/tools/note-finding.ts`, `src/lib/agent-tools/tools/revise-finding.ts`, `src/lib/agent-tools/attachments.ts`, `src/lib/agent-citation-context.ts`, `src/lib/agent-record-context.ts`, `src/lib/agent-tool-repair.ts`, `src/lib/citations.ts`, `src/lib/answer-sentences.ts`, `src/lib/agent-steer.ts`, `src/lib/llm.ts`, `src/lib/agent.ts`). Active PDF text selections and boxed regions automatically ride in the live turn view context without requiring manual copy-paste, and third-party PDF annotations (`/Highlight`, `/Text`, `/StrikeOut`, `/Widget`) attach directly to read results and `search_in_document`. Upgraded `read_pdf_page` with concurrent non-contiguous `pages: number[]` batching (up to 8 pages), `read_section` with `start` continuation, `read_figure` with `fullPage` fallback for vector/TikZ diagrams, `search_in_document` with up to 5 `queries` in one call, and `note_finding` / `revise_finding` with immediate `placeFinding` verification (`located` / `mismatch` / `absent` + `unstated` numbers) and next-turn `cachedReview` contradiction feedback — all within the strict `≤ 9,000 B` prompt-cache prefix budget, paired with a second Anthropic ephemeral cache breakpoint and `GB/T 9704` nested `〔2024〕` bracket citation support.
- **Zero-typing smart starters, silent 1-click highlights, bidirectional hover preview & keyboard mastery** (`src/lib/smart-starters.ts`, `src/lib/hover-highlight.ts`, `src/components/EmptyState.tsx`, `src/pages/ChatPanel.tsx`, `src/components/CitationChip.tsx`, `src/features/preview/PreviewPane.tsx`, `src/features/preview/CitationHighlight.tsx`, `src/features/preview/FindingLayer.tsx`, `src/features/preview/MarkLayer.tsx`, `src/features/preview/PageGutter.tsx`, `src/components/RecordPanel.tsx`, `src/features/preview/usePdfViewer.ts`, `src/components/DocumentSearch.tsx`, `src/components/OutlineSidebar.tsx`, `src/pages/chat/MessageList.tsx`, `src/components/RecentFilesList.tsx`, `src/App.tsx`). `ChatEmptyState` generates three document-aware starter questions from headings, tables, figures, annotations, and marks — 1-click sends immediately while `Shift+click` edits in the composer. Text selection offers silent 1-click **Mark**, **Note** (opening the margin note popover), and **Cite** (`⌘⇧C` formatted quote + page copy), alongside `Alt+drag` instant region boxing and off-screen selection hiding. Hovering any citation chip shows a non-modal quote & verdict card while illuminating matching passages (including cross-page `secondPage` spans) live on visible PDF pages, mirrored when hovering Record entries or margin dots. Added a transient jump-back/forward pill, global `⌘L` / `/` composer focus, `⌘8` comfortable zoom, cross-column `Alt+←/→`, `ArrowUp`/`ArrowDown` navigation in `⌘F` and Outline, and `ResizeObserver`-pinned streaming scroll with a `↓` return pill.
- **Serene visual elegance & modal exit choreography** (`src/components/ui/Modal.tsx`, `src/components/SettingsDrawer.tsx`, `src/components/ResizeHandle.tsx`, `src/hooks/useResizeWidth.ts`, `src/hooks/ThemeProvider.tsx`, `src/styles/tokens.css`, `src/styles/preview.css`, `src/styles/app/01-base.css`, `src/styles/app/02-shell-layout.css`, `src/styles/app/04-chat.css`, `src/styles/app/06-drawer-overlay.css`, `src/styles/app/09-palette-status.css`, `src/styles/app/11-pdf-layers.css`, `src/styles/app/12-shell-rail.css`). Lazy modals stay mounted after first open so Radix `data-state="closed"` exit transitions run smoothly; refined deceleration curves (`cubic-bezier(0.22, 1, 0.36, 1)`), softened page-slot borders, Night-mode `screen`-blended citation washes, CJK sans fallbacks, double-click divider width reset, and deduplicated `cycleTheme` steps.

## [28.0.0] - 2026-11-21

v28, "rock-solid desktop reliability, cold-boot zero-waterfall split, 100% verification precision, and reader undo/zoom polish" — full-stack bug elimination, capability hardening, and verification upgrades with **zero surface bloat** (`faces: 14`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`).

- **Desktop production fixes & zero-waterfall cold boot** (`src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `scripts/capability-scope.test.mjs`, `scripts/check-bundle.mjs`, `vite.config.ts`, `src/lib/llm-errors.ts`, `src/lib/tool-part.ts`, `src/session/useLazyDocAgent.tsx`, `src/lib/llm.ts`, `src/lib/claim-review.ts`, `src/document/index-queue.ts`, `src/lib/pagewise-chat-transport.ts`, `src/lib/prune-chat-history.ts`, `src/hooks/useDocAgent.ts`, `src/lib/agent-steer.ts`, `src/App.tsx`). Granted `"core:window:allow-destroy"` so `win.destroy()` inside `onCloseRequested` closes the window cleanly on `X` / `Alt+F4` in production builds (guarded by a new static `getCurrentWindow().*` capability test), added `http://asset.localhost` to `img-src` and `http://[::1]:*` to `connect-src` for Windows WebView2 standalone images and IPv6 local servers, and replaced Rolldown `manualChunks` with priority-ordered `output.codeSplitting.groups` plus pure `llm-errors.ts` / `tool-part.ts` / `useLazyDocAgent.tsx` boundaries so cold startup loads **zero** AI SDK, OpenAI, Zod, Markdown, Motion, PDF.js, or OCR chunks (enforced by `check-bundle.mjs`). Replaced `generateObject` (`json_schema`, which HTTP-400s on DeepSeek, OpenRouter non-OpenAI routes, and Ollama) in `claim-review.ts` with provider-compatible `generateText` (`Output.object` on OpenAI + `<think>`/fenced JSON parsing elsewhere, `60 s` timeout, and clean usage accounting), scoped DeepSeek `reasoning_content` injection strictly to the active turn so prior-turn CoT tokens are never re-billed, and reclaimed undelivered mid-run steer notes back into the composer draft when an answer finishes.
- **Native Rust zero-copy PDF cache, IPC cancel generations & mixed-scan/encrypted hardening** (`src-tauri/src/inspect.rs`, `src-tauri/src/annotate.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/doc_check.rs`, `src-tauri/src/secrets.rs`, `src-tauri/src/ocr_cache.rs`, `src-tauri/src/open_path.rs`, `src/lib/pdf.ts`, `src/lib/load-document.ts`, `src/session/useWorkbench.ts`, `src/lib/ocr/ocr-service.ts`). Upgraded `CachedPdf` to `Arc<Vec<u8>>` (`cached_pdf_arc`, reused by `annotate_file` and `read_file_bytes`), skipped `lopdf` structure-tree scans on untagged PDFs via `/StructTreeRoot` detection, preserved born-digital pages on mixed-scan PDFs, recovered borderless 2-column signature blocks in reading order, and added monotonic `gen` / `min_gen` cancellation to `read_file_bytes` so rapid document switches never cancel the incoming read. Normalized Windows `\\?\` verbatim path keys for session-password/cache eviction, aligned vault temp naming with `sweep_stale_temps`, serialized `ocr_cache_write` with Rust-side section merge while preserving pre-switch `"eng"` pages on `eng → chi_sim+eng` upgrade, removed the broken `asset://` fallback on encrypted PDFs, and evicted stale `pdf.js` caches before in-place reloads.
- **Strikethrough redline safety, subscript-aware PDF highlights & verification precision** (`src-tauri/src/annotate.rs`, `src/lib/strikethrough-check.ts`, `src/lib/quote-locate.ts`, `src/lib/citation-check.ts`, `src/lib/finding-anchors.ts`, `src/lib/export-annotated.ts`, `src/lib/quantities.ts`, `src/lib/passage.ts`, `src/lib/citations.ts`, `src/lib/answer-sentences.ts`, `src/lib/agent.ts`, `src/lib/agent-view-context.ts`, `src/lib/agent-tool-repair.ts`, `src/lib/model-capabilities.ts`). Citations and findings whose quoted wording is struck out (`<s>...</s>`, `~~...~~`, or overlapping a PDF `/StrikeOut` annotation) now automatically downgrade to `mismatch` (*Check the page*) unless the claim explicitly discloses deletion/revocation. Tuned `annotate.rs` highlight descent (`0.25 → 0.29`) with rotation-aware `Frame::Pdf` boxes and single-fill appearance streams so lowered inline subscripts (`r₁…rₙ`, `medianₖ`) are covered without encroaching on tight single-spaced lines below, and exported second-page highlight rects on cross-page findings. Unblocked narrow multi-line table cells and footnote-separated page seams in `quote-locate.ts`, isolated body paragraphs from smaller-font footnotes in `passage.ts`, added CJK foreign currencies (`美元`/`欧元`/`英镑`/`港元`/`日元`) + `万亿` + dimension-safe `statedIn` in `quantities.ts`, guarded `Sec.`/`Dr.`/`e.g.` abbreviations and comma page lists in `citations.ts`, and added text fallback for `includeViewingPage` on non-vision models plus read-budget `toolChoice: "none"` stop in `agent.ts`.
- **2D sub-pixel zoom, mark Undo/Redo (`⌘Z`), CJK OCR selection & `⌘F` polish** (`src/components/DocumentSearch.tsx`, `src/lib/ranked-search.ts`, `src/lib/document-search.ts`, `src/lib/ocr/ocr-text-layer.ts`, `src/features/preview/PageScroller.tsx`, `src/features/preview/page-layout.ts`, `src/features/preview/useAskSelection.ts`, `src/features/preview/PreviewPane.tsx`, `src/lib/mark-store.ts`, `src/features/preview/PageGutter.tsx`, `src/components/RecordPanel.tsx`, `src/features/preview/usePdfViewer.ts`, `src/components/OutlineSidebar.tsx`, `src/components/ThumbnailSidebar.tsx`, `src/styles/app/03-preview-pane.css`, `src/styles/app/11-pdf-layers.css`, `src/styles/app/12-shell-rail.css`). Fixed `⌘F` first-`Enter` step counter sync (`1 / N`), kept space-separated CJK BM25 query terms distinct, omitted spaces between adjacent CJK characters in synthesized OCR text layers, added 2D `(x, y)` sub-pixel zoom anchoring + live selection slot retention + viewport-edge drag auto-scroll + per-page multi-page mark text slicing, added a 30-step mark Undo/Redo stack (`⌘Z` / `⌘⇧Z` + Undo toast on delete), surfaced printed `/PageLabels` in Outline & Thumbnail sidebars, and fixed Night/Paper image & mark contrast plus `:root[data-material="on"]` vibrancy rules.

## [27.0.0] - 2026-11-21

v27, "zero-prompt macOS credentials, parallel native + WASM acceleration, and reader micro-ergonomics" — deep polish, bug fixes, and foundational engine upgrades with **zero surface bloat** (`faces: 14`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`).

- **Zero-prompt macOS credential vault & cold-start secret isolation** (`src-tauri/src/secrets.rs`, `src/lib/settings.ts`, `src/lib/types.ts`, `src/components/SettingsDrawer.tsx`, `src/components/settings/AssistantSettings.tsx`, `src/components/settings/GeneralSettings.tsx`, `src/App.tsx`, `docs/SECURITY.md`). Ad-hoc signed macOS `.dmg` builds change CDHash on every update, causing macOS `SecKeychain` to prompt for the login password once per provider on launch. macOS now stores API keys in an owner-only `0600` atomic file (`api-keys.vault` under `app_data_dir`, unreachable from `store_read_cmd` / `store_write_cmd`), migrating and deleting legacy `api-key/{provider}` Login Keychain entries once on first read so installs and upgrades never trigger Keychain password prompts again; Windows and Linux consolidate into a single `api-keys-v2` OS keyring entry serialized by `VAULT_LOCK`. On the frontend, `settings.json` tracks boolean `keyStored` metadata so cold-boot `loadSettingsMeta()` and `visionModelAvailable()` perform **zero** secret reads, concurrent key loads coalesce into a single promise, and opening Settings preserves the unlocked in-memory session cache.
- **Single-IPC preflight, scoped parallel PDF extraction & blank-page detection** (`src-tauri/src/lib.rs`, `src-tauri/src/inspect.rs`, `src/lib/preflight-document.ts`, `src/lib/load-document.ts`). Opening a document now combines `document_kind`, `file_stamp`, and `file_identity` into a single `preflight_document_cmd` file open (`≤ 128 KiB` head/tail read), folds cached vision and local OCR pages in parallel, and runs `pdf-inspector 1.27.0` Markdown + blank-page recovery concurrently with structure-tree outline and glyph-position extraction via `std::thread::scope`. Truly blank separator pages (`OCR_REASON_NO_TEXT` with no embedded figures) skip the Vision/OCR queue (`needs_vision: false`) while rotated and symbol-dense pages keep full `recover_blank_pages` recovery.
- **Region math LaTeX extraction, multi-page structured quotes & owner-locked PDF 1.5+ export** (`src-tauri/src/inspect.rs`, `src-tauri/src/annotate.rs`, `src/features/preview/region-snapshot.ts`, `src/features/preview/selection-quote.ts`). `extract_region_cmd` now runs `pdf-inspector 1.27.0`'s `MathGate::Pass` + `extract_math_latex_in_regions_mem(..., PositionFrame::Sheet)` to populate `RegionText.latex`, letting boxed or selected equations quote cleanly as `$...$` alongside Markdown tables, and `selectionQuote` preserves structured tables and equations across multi-page selections. `lopdf 0.45.0` loads owner-locked PDF 1.5+ `/ObjStm` files via `LoadOptions` and strips `/Encrypt` + `encryption_state` before writing annotated PDFs so exported highlights never corrupt object streams.
- **Three-tier WASM Relaxed SIMD OCR, `pdf.js 6.5` AcroForm extraction & cold-boot bundle slimming** (`src/lib/ocr/ocr-engine.ts`, `scripts/copy-ocr-assets.mjs`, `src/lib/pdf-annotations.ts`, `src/features/preview/AnnotationLayer.tsx`, `vite.config.ts`, `src/pages/ChatPanel.tsx`, `src/lib/llm.ts`, `src/lib/claim-review.ts`, `package.json`, `src-tauri/Cargo.toml`). Upgraded Tauri (`2.12.7`), `pdf-inspector` (`1.27.0`), `lopdf` (`0.45.0`, deduplicated), `keyring` (`4.2.0`), `pdfjs-dist` (`6.5.438`), AI SDK (`ai 7.0.179`, `@ai-sdk/openai 4.0.122`, `@ai-sdk/react 4.0.183`), `react` (`19.3.1`), `motion` (`14.14.0`), `vite` (`8.3.8`), and `vitest` (`5.1.1`). Local Tesseract WASM now probes `wasm-feature-detect` `relaxedSimd()` → `simd()` → scalar LSTM (`tesseract-core-relaxedsimd-lstm.wasm` staged for Apple Silicon & AVX2/AVX-512); filled AcroForm text/choice `/Widget` fields surface in document notes for the assistant without duplicating page overlays; and deferred `Markdown`, `zod`, `ocr`, and `motion` out of cold-boot `<link rel="modulepreload">` and entry chunks, cutting `index-*.js` from **355.7 KB → 252.5 KB** and `ChatPanel-*.js` from **202 KB → 54.9 KB**.
- **CJK IME composition safety, 120fps pinch-zoom, search navigation & Night/Paper polish** (`src/lib/ime.ts`, `src/components/ui/Modal.tsx`, `src/components/DocumentSearch.tsx`, `src/components/RecordPanel.tsx`, `src/features/preview/PageGutter.tsx`, `src/features/preview/PreviewPane.tsx`, `src/features/preview/usePdfViewer.ts`, `src/features/preview/PageScroller.tsx`, `src/features/preview/PageSlot.tsx`, `src/components/OutlineSidebar.tsx`, `src/components/WorkspaceHeader.tsx`, `src/lib/document-search.ts`, `src/lib/ranked-search.ts`, `src/hooks/useFollowAgent.ts`, `src/styles/tokens.css`, `src/styles/preview.css`, `src/styles/app/07-preview-chrome.css`, `src/styles/app/09-palette-status.css`). Guarded `Enter` / `Escape` handlers across `Modal`, `⌘F` search, floating Ask bar, margin mark notes, and Record edits against Safari/WKWebView CJK IME composition (`isComposing || keyCode === 229`). Trackpad pinch-zoom stretches existing canvases via CSS during gestures and settles with a single crisp HiDPI render after `120 ms`; stepping `⌘F` across pages records reader `Back / Forward` history (`Alt+←` / `Alt+→`) and preserves active hit ordinals across multi-occurrence line spans; cached `⌘F` NFKC folding, incremental BM25 (`bm25.buildMs`: **145 ms → 5.2 ms**), and windowed outlines (`outline.firstRowMs`: **349 ms → 142 ms**, **0** long tasks) keep 500-page documents instant; `useFollowAgent` stays pinned to the page cited by streaming prose after parallel tool bursts; and Night/Paper tints match across sidebar thumbnails and dark-theme scrollbars.
- Budget re-recorded: `faces` **14**, `tabs` **7**, `commands` **12**, `scanKnobs` **2**, `settingsRows` **8** (all unchanged), `copyKeys` **539 → 541**, `cssLines` **6,500 → 6,534**, `srcLines` **47,059 → 47,625**.

## [26.0.0] - 2026-11-21

v26, "effortless reading physics, adversarial entailment 2.0, and zero-trace encrypted PDFs" — all five architectural upgrades delivered with **zero surface bloat** (`faces: 14`, `tabs: 7`, `commands: 12`, `scanKnobs: 2`, `settingsRows: 8`).

- **Reader zoom physics, sub-page smooth scroll & back/forward history** (`src/lib/zoom.ts`, `src/features/preview/page-layout.ts`, `src/features/preview/PageScroller.tsx`, `src/features/preview/usePdfViewer.ts`, `src/features/preview/PreviewPane.tsx`). `⌘+` and `⌘-` now step monotonically from the resolved viewport scale instead of jumping across fixed presets or going dead on `Fit Width`. Added **Comfortable Fit** (`920 px` reading column cap), **Fit Page** (`⌘9`), cursor-anchored trackpad pinch-to-zoom (`wheel` with `ctrlKey`/`metaKey`), `⌘B` sidebar toggle, a 32-entry `(page, scrollTop)` reader **Back / Forward** stack (`Alt+←` / `Alt+→`), and sub-page smooth scrolling (`offsetForPageRect`) that glides citations, findings, marks, and active search hits into the reading band without jerking visible passages.
- **Pixel-accurate OCR text layer, cross-page marks & top-right `⌘F`** (`src/features/preview/PageSlot.tsx`, `src/lib/ocr/ocr-text-layer.ts`, `src/features/preview/useAskSelection.ts`, `src/features/preview/useSearchHit.ts`, `src/components/DocumentSearch.tsx`). `PageSlot` now passes `getPageGeometry` into `populateOcrTextLayer` with offscreen canvas `scaleX` glyph calibration so rotated and cropped scans align drag-selection highlights to the word box. Multi-page text selections group rects per page instead of dropping Page `N+1` highlights; `⌘F` docks unobtrusively to the top-right corner of the reader and tracks the active match ordinal (`matchOnPage`) so `Enter` / `⇧Enter` / `⌘G` steps through multiple hits on the same page.
- **Self-sufficient Living Margin & semantic gutter ties** (`src/features/preview/PreviewPane.tsx`, `src/features/preview/PageGutter.tsx`, `src/styles/preview.css`). When the 420 px chat column is closed — or in **Zen** (`⌘⇧F`) — the floating Ask bar now shows live tool progress, supports mid-run steering on `Enter`, surfaces inline error notices, and presents uncited/summary replies in a self-contained floating reply card with page chips and *Show in chat*. Upward-pulled margin cards render flipped leader elbows, and verified margin popovers use neutral semantic typography instead of danger-red diff classes.
- **Night & Paper reading modes (`settingsRows` unchanged at `8`)** (`src/styles/tokens.css`, `src/styles/app/03-preview-pane.css`, `src/styles/app/11-pdf-layers.css`, `src/components/settings/GeneralSettings.tsx`). Added **Night** (`[data-theme="night"]`, OLED-friendly dark canvas filter with `≥ 7:1` contrast and screen-blended marks) alongside a warm sepia tint on **Paper** pages inside the existing Appearance pill row.
- **Entailment 2.0: polarity, comparators, cross-format dates, row-scoped tables & Turn-1 Document Map** (`src/lib/polarity-check.ts`, `src/lib/quantities.ts`, `src/lib/citations.ts`, `src/lib/answer-tables.ts`, `src/lib/passage.ts`, `src/lib/quote-locate.ts`, `src/lib/agent-view-context.ts`). Closed mid-sentence and table `Source`-column claim-scope escapes; added high-precision bilingual contradiction detection for deontic modals (`shall not` ↔ `may`, `不得` ↔ `可以`), numeric bounds (`at least` ↔ `no more than`, `不少于` ↔ `不超过`), deadline/trend directions (`within` ↔ `after`), and sole-party swaps (`甲方` ↔ `乙方`); unified sub-month time units (`1.8 ms ≠ 1.8 s`, `3 days = 72 hours`), basis points (`150 bps = 1.5%`), English number words, spaced ranges (`10 – 15%`), and ISO/CJK/English calendar dates (`April 17, 2025 = 2025-04-17 = 2025年4月17日`); row-scoped aligned `≥ 3`-column data tables and disambiguated repeated same-page quotes; and added a cache-safe `≤ 1,200`-char Turn-1 Document Map (top-20 outline, table/figure/scan page ranges, and current-page marks). Measured across the corpus: **98.8%** verbatim quote location (**100%** on `contract-zh`, `contract-zh-rl`, `paper-en`, and `vicksburg-ocr`; **0 / 2,098** altered quotes, **0 / 128** cross-page splices), **130 / 130 (100%)** tampered numbers caught at **0 / 202 (0%)** false alarms, **36 / 36 (100%)** search, **90.0%** Chinese scan OCR under an English interface, and **100%** precision/recall on the new 6-category `eval/entailment.eval.ts` adversarial suite.
- **Zero-trace encrypted PDF unlock, `/AP` annotations, memory & cold-boot slimming** (`src-tauri/src/inspect.rs`, `src-tauri/src/doc_check.rs`, `src-tauri/src/annotate.rs`, `src-tauri/src/lib.rs`, `src/lib/pdf.ts`, `src/lib/ocr/ocr-engine.ts`, `src/lib/ocr/ocr-service.ts`, `src/App.tsx`). User-encrypted PDFs prompt for a password in an in-memory session modal (`unlock_pdf_cmd`), decrypting strictly in RAM and purging on document close without touching disk or keychain. PDF annotation export now writes explicit `/AP` multiply-blended appearance streams, orients `QuadPoints` by inherited `/Rotate`, and deletes replaced indirect objects (**610 / 613 = 99.5%** highlight text coverage). Eliminated a redundant `data.slice()` buffer copy in `pdf.ts` and a duplicate disk read in `read_file_bytes`, lazy-loaded drawers and Tesseract WASM workers with a 45 s idle reaper, added `file://` URI CLI decoding and Windows atomic-rename retry, and cut cold-boot entry JS from **665 KB → 355.7 KB** (`boot.appReadyMs`: **308 ms**, all **28** perf budgets green).
- Budget re-recorded: `faces` **14**, `tabs` **7**, `commands` **12**, `scanKnobs` **2**, `settingsRows` **8** (all unchanged), `copyKeys` **530 → 539**, `cssLines` **6,310 → 6,500**, `srcLines` **45,004 → 47,059**.

## [25.0.0] - 2026-11-19

v25, "the living margin, scans you can touch, and verification without false penalties" (`docs/reviews/2026-11-19-pagewise-v25-evaluation.md`).

- **The Living Margin & inline mark notes (`faces: 15 → 14`)** (`src/features/preview/PageGutter.tsx`, `src/features/preview/page-gutter.ts`, `src/features/preview/PreviewPane.tsx`, `src/App.tsx`). With the 420 px assistant column closed — or in **Zen** (`⌘⇧F`) — a compact floating Ask bar lets you ask without opening the panel; answers stream directly into margin cards beside the passages they cite, and clicking an answer card opens its full sentence and quote in place (with *Show in chat* one click away). `MarkNote.tsx` is retired: mark notes edit in an anchored popover right beside the mark's margin dot or card, saving on blur and unmount, and bottom margin cards backfill upward so none clips at the foot of the page.
- **Region selection asks or marks in one drag** (`src/features/preview/PreviewPane.tsx`). Dragging a region box automatically exits region mode and shows `[Ask about this] [Mark]` anchored to the box, reading embedded or OCR words inside it.
- **Scanned pages have a selectable, highlightable text layer** (`src/lib/ocr/ocr-text-layer.ts`, `src/features/preview/PageSlot.tsx`). Local OCR word boxes populate positioned spans inside `.pdf-text-layer` on image-only pages, so drag-selecting text, `[Ask about this]`, and `[Mark]` work on scans just as on digital PDFs.
- **Internal PDF links & printed page labels** (`src-tauri/src/inspect.rs`, `src/lib/page-labels.ts`, `src/features/preview/LinkLayer.tsx`, `src/components/DocumentSearch.tsx`). Internal `/GoTo` destinations jump within the document with a `[Back to page X]` toast instead of triggering an external browser prompt. Printed `/PageLabels` (`i`, `iv`, `A-3`) show on page footers, the toolbar, and the agent's context. `⌘F` is non-blocking so you can scroll and select while stepping through matches (`1 / N`, `Enter` / `⇧Enter` / `⌘G`), with multi-line highlight fallback and BM25 *Related pages* when an exact phrase is absent.
- **Honest sentence verification, Unicode quotes & negative quantities** (`src/lib/answer-sentences.ts`, `src/lib/quantities.ts`, `src/lib/quote-locate.ts`, `src/lib/ranked-search.ts`). Structural lead-ins (`The main clauses are:`) are excluded from `unchecked` counts; Unicode minus (`−12.5%`), parenthesized accounting negatives (`(12.5%)`), CJK units, and currency magnitudes (`$1.2M` vs `$1,200,000`) are verified accurately (**130 / 130** tampered numbers caught, **0%** false alarms); NFKC compatibility ligatures (`ﬁ`/`ﬂ`) and hyphenated line breaks locate cleanly (**98.5%** verbatim, **96.7%** elided, **0 / 127** cross-page splices); and BM25 tiered search hits **36 / 36 (100%)** on the evaluation suite.
- **Multi-provider protocol & structured history pruning** (`src/lib/llm.ts`, `src/lib/vision-api.ts`, `src/lib/prune-chat-history.ts`, `src/lib/agent.ts`). Reasoning budgets adapt across OpenAI `o1`/`o3`/`o4`/`gpt-5`, Anthropic/Gemini routes on OpenRouter, DeepSeek, and Qwen3; Ollama vision calls normalize `127.0.0.1` / `/v1` endpoints; long conversations preserve an extractive turn digest instead of dropping early turns cold; and steering mid-run keeps evidence already read.
- **Built-in sample document, 2×2 setup & quieter defaults (`settingsRows: 9 → 8`)** (`src-tauri/src/grants.rs`, `src/components/WelcomeView.tsx`, `src/components/settings/SetupAssistant.tsx`, `src/components/settings/AboutSettings.tsx`). Welcome offers *Try sample document* (`sample.pdf`); first-run setup presents **OpenAI**, **DeepSeek**, **OpenRouter**, and **Ollama (local)** in a 2×2 grid and verifies connectivity before saving; per-answer token usage defaults to off under **Assistant → Advanced**; and **About** adds an on-demand, zero-telemetry *Check for updates* action (with conditional Tauri updater signing wired in `release.yml`).
- **Durability & cross-platform polish** (`src-tauri/src/open_path.rs`, `src-tauri/src/annotate.rs`, `src/session/useWorkbench.ts`). Non-UTF-8 OS launch paths (`args_os`), startup open-error surfacing, offline USB/NAS recent-file preservation, window-close store flushes, external file-change reload prompts, and `[Reveal]` actions after exports.
- Budget re-recorded: `faces` **15 → 14** (`MarkNote` retired into the margin), `settingsRows` **9 → 8** (`showUsageLine` moved under Advanced), `copyKeys` **511 → 530**, `cssLines` **6,308 → 6,310**, `srcLines` **43,058 → 44,998**.

## [24.0.0] - 2026-10-18

v24, "answers that hold, a first run that does not break" (`docs/reviews/2026-10-18-pagewise-v24-evaluation.md` §5).

- **A long answer can quote its first pages again** (`src/lib/compact-run-messages.ts`, `src/lib/agent.ts`). Once a run passed 16,000 characters of tool output, the earlier pages were summarized to one line each, but the reader still answered "already read" when the model asked for them again, so it had to quote them from memory, and those citations came back not found. A page whose text is summarized is now forgotten as delivered and is read again in full. In a replay of a ten-page run, every page can still be quoted (it was 4 of 10).
- **A quote that keeps the page's Markdown is found** (`src/lib/quote-locate.ts`). The model reads pages as Markdown and copies `**bold**` or a `##` heading into the quote; these marks, and a typed `-` for the page's `−`, are now read as nothing. Located: **98.4%** of such quotes (eval gate 90%).
- **A quote shortened with "…" is found** (same file). Each part must be at least six characters long, in order, and within about a paragraph of the previous part, in reading order on a two-column page. Located: **97.6%** (gate 95%; it was 0). An elision that joins words from two pages is located **0 of 114** times (ceiling 1%). False positives on altered quotes stay at **0 of 2,116**. The prompt's page-span example no longer shows a quote of "…".
- **A file that won't open says why, in the reader's language, and what to do next** (`src-tauri/src/doc_check.rs`, `src/lib/open-error.ts`). An encrypted PDF showed the untranslated Rust error "PDF is encrypted" and a damaged one the parser's own message; a PDF over 256 MiB "opened" and then showed "File too large" on every page; dropping a DOCX or a HEIC photo did nothing; and the open dialog offered TIFF on Windows, whose webview cannot show it. Every refusal now starts with a stable code (password-protected, damaged, too large, unsupported type) and the app shows a translated next step: remove the password by printing to PDF, download the file again, split it, or convert it to PDF or JPEG. The size is checked before the file is read. Whether a file is a PDF or an image, and which image type, now comes from its first bytes, not its extension. A drop with nothing openable shows a toast, and TIFF is offered only on macOS. A PDF "protected" only by an owner password still opens. Entering a password in the app is not supported yet.
- **Rotated pages: a test, and a correction to the v24 evaluation** (`src-tauri/tests/fixtures/rotated.pdf`, `src-tauri/src/inspect.rs`). The evaluation measured 33 of 40 lines on a `/Rotate 90` page and blamed rotation. The cause was its sample: ReportLab's `setPageRotation(90)` swaps the MediaBox to `[0 0 792 612]` but leaves the portrait content where it was, so seven lines sit above the page, where no reader draws them (poppler finds 33 too), and the same page without `/Rotate` loses the same seven. A page turned in a reader and saved keeps its box and only gains `/Rotate`, and already gave all 40 lines. A new fixture, rebuilt byte for byte by `build_rotated.py`, now checks that at 0, 90, 180 and 270 all 40 lines reach both the page text and the citation runs, and that every line inside the box of a ReportLab-shaped page still arrives. No extractor code changed.
- **Keep remembers that it was pressed, and the record does not take the same entry twice** (`src/components/MessageAssistantFooter.tsx`, `src/lib/finding-store.ts`). Whether an answer had been kept lived in the footer's own state, so switching to the record tab and back offered Keep again, and a second press wrote a second identical finding that the export carried twice. It is now read from the record: the button stays "Kept" across tab switches and reloads, and offers Keep again once the entry is removed. The record refuses an entry with the same claim, quote and pages in the same document, whoever writes it; the assistant's `note_finding` is told "already recorded".
- **Copy and Keep under an answer show their icons and words again** (`src/styles/app/13-chat-late.css`). A fixed 26 px width meant for icon-only buttons made the row read "CopyKeep". `ui:inventory` now checks that every button under an answer fits its content, draws its icon inside it, and does not overlap its neighbour.
- **The "…" menu's icons, labels and shortcuts are spaced apart again** (`src/styles/preview.css`, `src/components/WorkspaceHeader.tsx`). `.anchored-popover button { display: block }` took every menu row out of its flex layout ("…conversationCtrl+F"). The rule now skips list rows, and the shortcut is its own `<kbd>` at the right edge. `ui:inventory` checks that the parts of each row are at least 4 px apart.
- **With no AI connected, the chat says what works, offers one way to connect, and keeps the question already typed** (`src/components/EmptyState.tsx`, `src/pages/ChatPanel.tsx`, `src/pages/chat/Composer.tsx`). Before, there was one grey line, a composer whose Enter only opened Settings, and nothing saying page text would go to the provider. The panel now says reading, search and OCR already work, offers a single "Connect AI" button, and says the pages the assistant reads go to the provider you choose. A question sent before connecting stays in the composer and is sent once, by itself, after a provider is connected and Settings closes. Cancelling sends nothing.
- **A red citation chip explains itself beside the chip** (`src/components/CitationChip.tsx`). A "not found" chip showed only a small "1✗"; clicking it turned to the page with nothing lit, and the reason went to a toast at the bottom-left. Clicking it, or pressing Enter on it, now opens a popover with the quote, why it is red, and three next steps: search the document for the quote's opening words, ask the assistant to cite again (the request goes into the composer for the reader to send), or open the page anyway. The sentence it supports gets a dashed red underline while the chip is red. Green chips work as before.
- **Provider errors say what went wrong and what to do next** (`src/lib/llm.ts`). Errors were sorted by HTTP status alone: OpenAI's `insufficient_quota` 429 said "try again shortly", DeepSeek's 402 and 503 showed raw text, WebKit's "Load failed" on macOS and Linux was not recognised as a network failure, and an Ollama model without tools showed the registry's message. The body's `code`, `type` and message are now read too: an empty balance says to top up at the named provider, an overloaded one to try again in a minute, a model without tools to choose another, an over-long conversation to start a new chat, and a fetch failure to check the network, or whether Ollama is running when the server is local. A genuine rate limit still says to retry shortly.
- **A failed save is said once and stays on screen until a later save works** (`src/lib/store-health.ts`, `src/lib/json-store.ts`, `src/chat/persist.ts`, `src/components/WorkspaceHeader.tsx`). A failed conversation autosave printed only a development-build warning, and failed writes of marks and findings were retried in silence, so a disk that had stopped accepting writes looked like a working one. The first failure of each kind now raises one toast naming what did not save, and a red "Not saved" stays beside the file name until a write of that kind succeeds. Retrying is unchanged; the save before switching documents no longer raises a second toast of its own.
- **The live evaluation can record a baseline: 114 questions in five kinds, each asked several times and scored per kind** (`eval/questions.ts`, `eval/live/run.mjs`, `eval/live-score.eval.ts`, `.github/workflows/live-eval.yml`). There were 36 single lookups. Now there are also 26 list or table questions, 17 that need more than one page, 15 the document cannot answer and 20 on the scanned Vicksburg pages. Each question has a stable id, the wordings its pages are derived from and, for most, the facts a right answer must state, all read off the extracted page text. The runner asks each question `--repeat` times and records which tools were called at each step. The scorer reports, per kind: quotes found on their page, the right page (every page, for a cross-page answer), facts stated, correct refusals, and citations whose quote is on no page at all. A manually run workflow does all of this on GitHub Models with the run's own token, or with a `PW_EVAL_API_KEY` secret when one is set. No baseline is committed yet: recording one needs that workflow run. The search gate still measures the original 36 lookups.
- Budget re-recorded: `copyKeys` **486 → 511** (the no-key empty state, provider errors, "Not saved", the red chip's popover, file-open errors), `cssLines` **6,188 → 6,308** (the empty state, the "Not saved" mark, the menu shortcut, the popover), `srcLines` **42,047 → 43,058**.

## [23.0.0] - 2026-10-15

v23, "first a reader" (`docs/reviews/2026-10-15-pagewise-v23-evaluation.md` §3.2).

- **Report a problem** (`src/lib/report-issue.ts`, Settings → About). Opens a pre-filled GitHub issue with the version, the OS family and the interface language — never a document's name, path or text — and an issue template. Nothing is sent unless the reader submits it; no telemetry.
- **The welcome screen says what works without AI**: reading, search and local OCR. It said "Connect AI, then open a document", which read as if nothing worked until a key was set.
- **When to release** is written down (`docs/RELEASE.md`): data-loss fixes at once, everything else at most weekly, each round of work as one major version.
- **The CSV says the chip's level** (`src/lib/answer-tables.ts`). Its level column ignored the model's review: a citation the model read as contradicted exported as "Verified", and one not found that the model read as supported as "Not found", where the chip said "not found" and "check". (From the review of 21.1, §1 #6.)
- **A report export waits at most 4 s for its entries' checks** (`src/session/useWorkbench.ts`). 21.1.0 ran them first so the model's verdicts are filed against the page as it reads now; a scanned page not read yet is an OCR reading or two, and the export sat with nothing on screen. An entry whose check is still running files no verdict, as before 21.1. (§1 #9.)
- **The AppImage stays as it is.** Its three identical 11 MB copies of librsvg looked like 22 MB to save; measured, squashfs already stores identical files once — the image is 94,228,480 bytes either way — so the item in the v23 evaluation is dropped.
- Budget re-recorded: `copyKeys` **484 → 486** (the About row's label and action), `srcLines` **41,973 → 42,047**.

## [21.1.2] - 2026-10-15

Fixes from the review of 21.1 (`docs/reviews/2026-10-15-pagewise-v23-evaluation.md` §1).

- **A scan that switched to both OCR models stays switched** (`src/lib/ocr/ocr-service.ts`). A page read and saved in English before the switch — a cover, a blank page — made the English cache section non-empty, and an all-short section counted as confident English, so the next open picked English and read the whole scan again, every time. The section with more pages now wins, and pages too short to judge no longer count as English.
- **A page read in English is not saved as a both-models reading** (same file). Pages read before the switch were written into the both-models section and trusted from then on, garbage and all. Each page now records the models it was read with, and a section only receives its own; the English pages are read again with both models next time.
- **Vision models of text-only families are let through** (`src/lib/model-capabilities.ts`). `qwen3-vl` matched `qwen3` and `mistral-small3.x` matched `mistral` by prefix, both text-only, so 21.1.0's vision check stopped every figure and scan for readers who had chosen them in Ollama. They have their own entries, and a name that says it sees is not taken for text-only because of its family's prefix.
- **The line under an answer follows a change of OCR language** (`src/components/MessageAssistantFooter.tsx`). It kept the old counts, and "ask the model" sent the old words; it now recounts when the checks are forgotten.
- **The annotated PDF goes through an exclusive temp file** (`src-tauri/src/annotate.rs`). It was saved through `<file>.pdf.partial` with `File::create`, which truncated a reader's file of that name and followed a symlink there; a failed save left the file behind.
- **Temp files are short-named, and leftovers are swept** (`src-tauri/src/store_io.rs`, `lib.rs`). `<file>.<pid>.<n>.pagewise-tmp` pushed a long but legal file name past 255 bytes and the export failed; temps are now `.pagewise-<pid>-<n>.tmp` beside the file. One a crash left in the app's data folder is removed at the next launch.
- Comments that still described the save dialog as granting a whole folder now say one file, once.
- Budget re-recorded: `srcLines` **41,924 → 41,973**.

## [21.1.1] - 2026-10-15

Page numbers show again, and v22's last item (`docs/reviews/2026-10-15-pagewise-v22-evaluation.md` §3.3 item 12): measure the six things the v20, v21 and v22 reviews could only mark "not measured", then fix what is over. One was.

- **Page numbers show again** (`src/features/preview/PageSlot.tsx`, `src/styles/preview.css`). The number sits in the gap below each page, and the page slot clipped its content so a mark could not draw over the next page — which hid the number on every page. The clip is now an inner box (`.pdf-page-clip`) around the canvas, the text layer and the overlays; the number is outside it. `ui:inventory` checks it: page numbers and margin cards are drawn and none is cut by a box that clips it.
- **Five measurements join the perf probe** (`scripts/perf-probe.mjs`, `src/lib/perf-counters.ts`), each recorded first and budgeted with the probe's usual room:
  - idle main-thread work with a document open: **1.9–2.3 ms/s** (budget 8) — nothing polls or animates;
  - `getPageGeometry` calls per mounted page with one overlay on every page: **1.5** (budget 3);
  - pages rasterized from the end of a fling to the settle: **1.0 per mounted page** (budget 2) — the end of "hurry" re-renders what it drew rough, once;
  - a 1,000-entry outline: first row in **243–349 ms**, one long task of ~186 ms (budgets 900 ms, 2) — under the thumbnails' 600 ms, so it stays unwindowed;
  - BM25 over 500 pages: **130–163 ms** to build the index, 1.4 ms to read it (budget 450 ms).
- Budget re-recorded: `srcLines` **41,892 → 41,924**.

## [21.1.0] - 2026-10-15

v22: the first open has to work. No breaking change, so a minor release under the SemVer policy. From `docs/reviews/2026-10-15-pagewise-v22-evaluation.md`.

- **A Chinese scan reads under an English interface** (`src/lib/ocr/ocr-language.ts`, `src/lib/ocr/ocr-service.ts`, `eval/ocr.eval.ts`). Local OCR's models followed the interface language alone, so a Chinese scan opened under an English interface was read with English only: **2.2%** of its quotes located, against **87.8%** with both models — every citation "unconfirmed", and nothing said why. Each document now reads with English first; a page whose words come back under a mean confidence of 50 is read again with both models, and when they do at least 10 points better the document reads with them from then on. The choice is remembered with the OCR cache. A page with little text, or a document where two such tries did not help (a photo, a form), stays with English. The second reading is a try: when it fails or runs out of time, the page keeps what English read, and each reading has its own 90 s. The OCR eval gates it: Chinese prose under an English interface **87.8%** (≥ 85%), all 10 Chinese pages read again; of the 41 pages read with English, 1 is read again (a poorly scanned page of the fetched GeoBase document) — reported by the suite as the rule's cost. No setting was added.
- **A failed OCR cache read no longer drops the other language's pages** (`src/lib/ocr/ocr-store.ts`, `ocr-service.ts`). The write after it was taken for a fresh file and carried one language's section alone; now it does not happen, and the pages stay dirty for the next try — including pages read just before a change of language, which are held and written at the next flush.
- **A setup that cannot see says so instead of failing a call** (`src/lib/settings.ts`, `src/lib/model-capabilities.ts`, `src/lib/agent-tools/tools/read-figure.ts`, `src/document/index-queue.ts`). The default provider, DeepSeek, has no vision model, so its scan slot fell back to the chat model: every figure and every unread scanned page was a render, a spent allowance and a request bound to fail. `read_figure` now answers `NO_VISION_NOTE` before anything is spent; a sweep stops asking for vision and keeps what local OCR read; an explicit read records "no vision-capable scan model is configured".
- **A stopped reading line offers the way on** (`src/features/preview/ReadingLine.tsx`, `PreviewPane.tsx`, `src/App.tsx`). "Read 50 of 300 — 250 pages left, read on demand" had no button; it now carries "Read pages with no text", the palette's own command with its confirmation of the count and the cost.
- **A save dialog grants the one file it returned, once** (`src-tauri/src/grants.rs`, `lib.rs`). It granted the whole folder for the session, so after one export to `$HOME` any webview script could write any file there, `~/.bashrc` included.
- **Writes go through a temp file no reader's file can be** (`src-tauri/src/store_io.rs`). The temp was `<file>.tmp`, created with `create`: a file of that name beside an export was truncated and renamed away, and a symlink there was followed. It is now `<file>.<pid>.<n>.pagewise-tmp`, created exclusively; a file already at that name is refused and left alone.
- **A full record is said again for a later refusal** (`src/lib/store-health.ts`), at most every 30 s; it was said once a session, and a later edit refused was lost at quit in silence.
- **Pages already read count against `maxChars` in a range** (`src/lib/agent-tools/reading.ts`); a repeat of a long range came back as one marker per page, past the cap.
- **A drop is granted off the event loop** (`src-tauri/src/lib.rs`).
- **A red chip can be sent to the model** (`src/lib/claim-review.ts`, `citation-check.ts`, `trust-level.ts`, `MessageAssistantFooter.tsx`). "Ask the model" counted only citations whose words were found; one whose words were not on its page could only say "not found". It is now asked about too, against that page's text, whole, the prompt saying the words are not on it word for word. A page longer than 4,000 characters is not sent: cut short, its first half could read as support that a condition further down takes back. A model that reads the page as supporting the sentence moves it to "check" — a paraphrase to look at — never to verified; a page the document does not have, or one with no text, has nothing to send.
- **A verdict is a reading of one passage** (`src/lib/claim-review.ts`, `export-brief.ts`, `answer-tables.ts`, `answer-sentences.ts`). Reviews were keyed by path, sentence and quote, so a page read again — a scan with both OCR models, a page indexed again, which leave the file's stamp alone — kept the old verdict on new words. The key now carries the page and a fingerprint of the passage sent; another passage, no verdict. A change of OCR language now also forgets the document's page runs and citation checks (`src/lib/ocr/ocr-events.ts`), so the chips check again against the words now recognised — until then they kept describing the old ones. A kept 21.0 review, which does not say what it read, is not read back. The brief's export runs its entries' checks first, so their verdicts are filed against what the page says now.
- Budget re-recorded: `srcLines` **41,443 → 41,892**. No surface came back.

## [21.0.1] - 2026-10-15

A fix for a data loss 21.0 introduced on macOS, found by the review after the release.

- **Opening a document from Finder no longer forgets the library** (`src-tauri/src/grants.rs`). macOS hands a double-clicked file to the app as an `Opened` event *before* `didFinishLaunching`, so before 21.0's `restore` had read the granted-documents list back. The grant wrote the list as it stood in memory — that one file — over the list on disk; `restore` then read one entry, the front end saw every other recent document as ungranted, removed it from the library and pruned its chat. A grant before `restore` is now held in memory, and `restore` merges it into the list it reads (`merge_persisted`, tested) and writes once.
- **Windows paths reach the app without the `\\?\` prefix** (`src-tauri/src/grants.rs`, `open_path.rs`, `lib.rs`). `canonicalize` returns the verbatim form, and 21.0 handed it to the front end from the dialog, a drop and a launch: the same file became a second recent entry beside 20.0's, the prefix showed in the library, and a kept model review (keyed by path) did not carry over. `for_front_end` strips it (`\\?\UNC\…` becomes `\\…`); grants are still checked against the canonical form.
- **The release gate says why when a commit has no CI run** (`.github/workflows/release.yml`). `.[0]` of an empty run list printed `null null`, so the "push the commit to main first" branch never ran and such a release waited 30 minutes before failing for the wrong reason.

## [21.0.0] - 2026-10-15

What the reader keeps and what the tools tell the model, made true before anything is added. No new surface, no new setting: a blank page no longer cuts a whole-document answer short, a downgrade or a full record no longer deletes the reader's text, nothing in the webview can grant itself a file, a release waits for its own CI, and the model's review of the citations is one call and survives reopening. From the independent v21 review (`docs/reviews/2026-10-15-pagewise-v21-independent-review.md`).

**Upgrading.** The first 21.0 launch carries 20.0's recent documents over once, into a list only the Rust side reads (`granted-documents.list`); the folders save dialogs granted are no longer kept between launches (every export asks where to save anyway). Nothing else on disk changes shape: the stores keep their versions, so going back to 20.0 reads them as before (and leaves `claim-reviews.json` alone).

- **A blank page no longer ends a range read** (`src/lib/agent-tools/reading.ts`, `src/lib/agent-tools/tools/read-page.ts`). Measured against the budget, an empty page affords 0 characters, so `read_pdf_range` stopped at the first one with `budgetExceeded` and the note telling the model to stop reading and answer from what it had — and `nextStart` pointed back at the same blank page. A scan's first blank separator page cut every whole-document answer short there, silently. The v21 evaluation recorded this as fixed; it was not. Now an empty page says `[this page has no text]` (both readers), costs nothing, and the range carries on. A page that could not be indexed is marked in place and its reason travels in `indexingFailedReasons` — the reason was consumed when read, and a range kept only the page numbers. And a page already returned in this run is answered before it is read, as the single-page reader always did, so a repeat inside a range no longer pays a second vision call for a page that failed. Pinned by four contract tests, two of which fail on 20.0.
- **A downgraded build never writes a later version's record** (`src/lib/json-store.ts`, `src/lib/index-store.ts`). A store written by a later PageWise was read as empty, its blob stashed under `<key>.newer`, and the next flush wrote the open documents over the key — after which the findings sidecar's prune deleted the bodies of every other document, and nothing reads `.newer` back, so going back to the later version did not restore them either. Now such a store is not written at all: marks and findings keep the edit in memory and say so (`toast.storeNewer`), the index cache keeps this session's pages in memory only. `src/lib/store-held-back.test.ts`, `src/lib/index-store.test.ts`.
- **The total cap never drops another document** (`src/lib/json-store.ts`). It was applied at flush by skipping whole documents in file order, so one edit near 5,000 findings or 20,000 marks could make another document's record vanish from disk — and its bodies be pruned — while the screen still showed it. Now a document the flush did not touch always keeps its place; an edit that would pass the total leaves the disk's copy of that document as it was, stays in memory for when there is room, and the reader is told (`toast.storeFull`).
- **Nothing in the webview can grant a path** (`src-tauri/src/grants.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/open_path.rs`, `src/lib/allowed-paths.ts`, `src/hooks/useTauriFileDrop.ts`). The file allowlist was filled by `register_allowed_path`, a command that granted any path the webview named and widened the asset protocol to it — so a script in the webview could grant itself `~/.ssh/id_rsa` and read it, or `$HOME` and write into it — and the save-as folders were kept in `allowed-paths.json`, a store the webview writes, and re-granted at every launch. The command is gone. A grant now comes only from Rust observing what the reader did: the open dialog (`pick_document`), the save dialog (`pick_save_path`, its folder for this session only), a drop on the window (granted, then announced as `pagewise://dropped`), a file the app is launched with or handed by a second launch or macOS, and Rust's own `granted-documents.list` of earlier grants — a name the store commands refuse. Only existing files with a document extension are granted; folders only by the save dialog. The first launch carries 20.0's recents over once. The webview can ask (`path_granted`), never grant; the JS dialog plugin, its `dialog:default` permission and its npm package are removed. Asserted in `scripts/capability-scope.test.mjs` (no granting command in the handler, no call from `src`, the list unreachable by store commands, the same document types on both sides).
- **A release waits for CI on its own commit** (`.github/workflows/release.yml`). 17.0, 18.0, 19.0 and 20.0 were each published while CI on main was red for the commit the tag pointed at — an event-order assumption, a missing Cargo feature, a stale import and a Windows path, a perf harness that did not know 20.0's store commands — and each was fixed after the installers were up. `prepare` now reads the `ci.yml` run for `GITHUB_SHA` on main and refuses unless it concluded `success`, waiting up to 30 minutes for one in progress.
- **The evaluation's corpus cache is written atomically** (`eval/lib/corpus.ts`). Six eval files load the corpus in parallel workers, and a plain `writeFileSync` let one parse a dump another was still writing — `Unexpected end of JSON input` failed `eval` on a docs-only commit on main. `numbers.eval.ts` now says that the fetched documents are missing (`npm run eval:fetch`) instead of a bare `121 > 150`.
- **Every file the app writes is synced before it is renamed** (`src-tauri/src/store_io.rs`, `ocr_cache.rs`, `annotate.rs`, `lib.rs`). The OCR cache renamed an unsynced temp file, the annotated PDF likewise, and the Markdown export wrote in place; `docs/SECURITY.md` said "every JSON store" and was wider than the code. Now all three go through temp + `fsync` + rename + directory `fsync`, and the document says so.
- **A build without its OCR or pdf.js assets fails** (`scripts/copy-ocr-assets.mjs`, `scripts/copy-pdfjs-assets.mjs`). Both exited 0 with a warning when the package was missing, so a bundle could ship with local OCR unable to start. Measured staged size of `public/ocr`: **10,674,442 B**.
- **The long-chat request budget is compared at last** (`scripts/perf-probe.mjs`). `longchatRequestBytesMax: 40_000` had been in the budgets with no `check()`; the question after 100 turns sends **12,211 B**. README's "nine scenarios, twenty budgets" is now four scenarios, twenty-two budgets.
- **Error messages name the Settings that exists** (`src/i18n/locales/*.json`, `src/lib/llm.ts`, `docs/RELEASE.md`): "Settings → AI Provider" (a tab removed in 18.0) is now "Settings → Assistant → Advanced".
- `vitest.config.ts` names what `npm test` runs (`src/**`, `scripts/**`), so a stray `*.test.ts` at the root no longer joins the suite.
- **The system prompt stops promising a `figures` attachment** (`src/lib/agent.ts`). It said every read carries `figures` / `pagesWithFigures`; reads carry `links` and `marks` only, and `pagesWithFigures` is in the outline. The sentence now says so: **+3 B**, prefix **8,925 → 8,928 B / 9,000**, tool digests unchanged.
- **Every document tool names itself in the step list** (`src/lib/tool-steps-summary.ts`). `read_figure`, `read_section`, `note_finding` and `revise_finding` showed "Working…" while running and after, though each had its sentence in the catalogue for its progress line; they now use those sentences (a figure names its page, a section its title). A test walks `DOCUMENT_TOOL_NAMES`, so a tool added without a case fails.
- **A figure refused for allowance says so** (`src/lib/agent-tools/tools/read-figure.ts`). It answered with the page scan's note — "this page has no extracted text" — about a page whose text the model may just have read. `FIGURE_LIMIT_NOTE` says the figure was not examined.
- **Scanned tables are not a promise, and the documents say it** (`eval/README.md`, `eval/ocr.eval.ts`, `README.md`). 68.7% of scanned table cells and 78.0% of two-column quotes are found, and neither has a gate; they were "reported". They are now marked *not a promise*, with why, what a miss looks like to the reader (*unconfirmed*), and what raising them to a gate would take — and README's "on scanned pages too" says it means prose.
- **The shortcut table no longer suggests Esc leaves Zen** (`src/i18n/locales/*.json`): "Close overlay" is "Close a menu or dialog (Zen has its own key, above)".
- **One call reviews many citations, and the verdicts survive reopening** (`src/lib/claim-review.ts`, `src/components/MessageAssistantFooter.tsx`, `src/session/useWorkbench.ts`). "Ask your model" made one `generateObject` per citation, each resending the instructions, and kept the verdicts in a memory map the document's close cleared — so a reopened document exported an empty model column (read as "never reviewed") and asking again paid again. Now up to `REVIEW_BATCH` (8) citations go in one call, each numbered with its own passage; an entry the answer leaves out or gives twice fails alone. Verdicts are written to `claim-reviews.json` beside the file's stamp and read back when the document opens, so the chips, the CSV and the brief show them again through `cite.review.*`; a changed file drops them, and a citation already reviewed is not asked about again. The button says what it will send: "N citations, M calls". A file written by a later PageWise is not written. `audit:claims` now expects one call for its two citations.
- Budget re-recorded: `srcLines` **41,202 → 41,395** (the batch 3–5 code above). No surface came back.
- **A red chip says why it lights nothing** (`src/components/CitationChip.tsx`, `src/pages/ChatPanel.tsx`, `src/App.tsx`). A citation whose words were not found turned the page and cleared the highlight on click, so "not on this page" read as a lookup that worked; the reason was only in the tooltip. The click now says it, in the chip's own words, as a toast.
- **Settings rows are counted as a reader sees them** (`scripts/complexity-budget.mjs`, `scripts/ui-inventory.mjs`). The model row and the Advanced row are plain `settings-row`s, in neither the budget's count nor the inventory's selector: both said 7 for a page that shows **9**, and both now say 9.
- **One stop rule for a run** (`src/lib/agent.ts`): the step cap and the meta-tool loop guard were written out twice, once for the constructor and once per run; `stopWhenFor` is now both.
- **Closing a document takes its index failure reasons and pending corrections with it** (`src/document/index-queue.ts`, `src/lib/document-scope.ts`). `cancelIndex` left each page's failure reason behind, and `clearSteerNotes` had no caller in the app, so a correction typed for one document's run could reach the next.
- **A one-page document keeps the header's centre** (`src/components/WorkspaceHeader.tsx`): the page control returned nothing, and the name and tabs slid into the middle.
- **Two audits read the prompt again** (`scripts/table-audit.mjs`, `scripts/citation-audit.mjs`). The system message is an array of parts once it carries OpenAI's cache breakpoint, and `String()` of it was "[object Object]", so "system prompt asks for cited tables" failed on every run, main included. `audit:citations` also still counted citations where 20.0 counts sentences.
- From the review of this release: the kept model reviews are read before the document is ready, so "Review citations" never sends (and bills) a citation whose verdict is still on its way from disk; and a range's blank- and failed-page markers count against `maxChars`, so a run of blank pages stops with `nextStart` instead of passing the cap while reporting the range whole.
- Budget re-recorded: `settingsRows` **7 → 9** (counted, not added), `srcLines` **41,395 → 41,443**.
- Budget re-recorded in this commit: `copyKeys` **482 → 484** (the two toasts above), `srcLines` **41,036 → 41,202**. No surface came back.

## [20.0.0] - 2026-10-15

The structural debt the 20.0 evaluation found, paid — ten changes, each with a number and, where a number is the point, a gate behind it — and the answer's sentences now carry states, in the page margin. No new surface, no new setting.

- **A background sweep reads at most `DEFAULT_AUTO_INDEX_PAGES` (50) pages — OCR included** (`src/document/index-queue.ts`). The page cap used to be disabled whenever local OCR was on, so opening a 300-page scan recognised every page it could not read: about 6.6 minutes of CPU → **≤50 pages, ≈66s** (2.64s a page, measured for the 20.0 review), with the reader's cloud preference still bounding the billed calls. "Read pages with no text" and "Reindex" are unchanged: both name their page count up front and read as many pages as the reader agreed to. Deleted with this: the `cap: null` sweep and the `allPages`/`cap` options no caller passed.
- **One page render for the vision model: 1,024px / q0.80** (`src/lib/pdf.ts`, `src/document/index-queue.ts`). The `VISION_OCR_POOR_*` branch — a page local OCR read poorly was sent at 1,568 / q0.85 — is deleted, and the comment that justified it says the measured numbers now: the larger render is **2.0–2.2×** the bytes (re-measured on the eval corpus with `magick`), not the "3–4×" it claimed. `read_figure`'s region render keeps the larger size, and the comment says what it buys and what it costs: a 416pt figure crop is 538px across inside the page render versus 1,568px here (2.9× per axis), for 288 KB against 146 KB (2.0×) — one deliberate call per figure, never the sweep's path.
- **`index-cache.json` keeps paid text across a version bump** (`src/lib/index-store.ts`). The store now takes the same `migrateStored`/`preserveNewer` route as marks and findings, so a build that does not know the stored version stashes the blob under `index.newer` instead of reading the store as empty and writing over it — one downgrade used to re-bill every page of it (≈$0.086 per 20-page scan; the target is **0**). `VERSION` is stated and written explicitly, with the first migration's slot ready.
- **A figure is described once per run** (`src/lib/read-figure.ts`, `src/lib/agent-tools/reading.ts`, `src/lib/agent-tools/tools/read-figure.ts`). A repeat of `read_figure` for the same figure returns a pointer note instead of the crop: **0 extra vision calls, 0 extra tokens** (a repeat was ≈$0.004–0.011) and no scan allowance spent. Same delivered-set and generation guard as pages; the key names the figure, so a second figure on the page is still read.
- **`check:budget` runs in the gates at last** (`package.json`, `.github/workflows/ci.yml`, `scripts/complexity-budget.mjs`). It is in `prebuild` — so `npm run build` and CI's `test` job go red on a raised number — and its own step in `windows-checks`; verified red/green locally. Two of the eight numbers were not measurements and are fixed: `tabs` read a `PANEL_TABS ? 2 : 2` constant that could not move (now the panel's own union), and `settingsRows` counted class-name literals in the source — 5 for a page that shows 7 rows. Snapshot: `settingsRows` **5 → 7**, `srcLines` **38,564 → 38,735** (nothing came back; the six changes' helpers and the prose that records each number live in `src`). The header and both error messages stop pointing at an `npm run budget` that does not exist. Re-recorded again by 20.0's persistence batch, in the commit that raised them: `srcLines` **38,735 → 39,996**, `copyKeys` **473 → 479** (the snapshot counts the whole tree; this batch's own catalogue adds one key — the unreadable-store toast), `cssLines` **6,003 → 6,011** — no surface came back.
- **`document-scope` closes the last two registries** (`src/lib/document-scope.ts`, `src/lib/usage-tracker.ts`, `src/lib/index-store.ts`). The per-document vision call and usage maps and the index store's fingerprint map are registered like every other per-document cache: a reopened document no longer shows the previous session's "used N scan calls", and fifty documents no longer leave fifty entries. The A/B leak test covers both.
- **Every store file is written atomically, and a file that cannot be read is never written over** (`src/lib/atomic-store.ts`, `src-tauri/src/store_io.rs`, `src/lib/store-health.ts`). The store plugin's `save()` was `create_dir_all` + pretty JSON + `fs::write`, and its load error was swallowed (`let _ = store_inner.load()`), so a crash mid-write left a file that read back as an *empty* store — and the next save wrote that emptiness over the reader's marks, findings or chats. Now every store file goes through `store_write_cmd`: a sibling temp file, fsync, rename, directory fsync, so a reader has the previous copy or the new one and never half of either. A file that exists and cannot be parsed raises on every read *and* every write, so it is left exactly as it is; the stores keep answering "no data" (a corrupt store must not block opening a document) and the app now says which file it could not read, as a toast (`toast.storeUnreadable`). Proved by `src/lib/store-integrity.test.ts` (a torn `marks.json` stays byte-identical through a failed flush, and the marks stay in memory for the retry) and `src/lib/atomic-store.test.ts`.
- **`store:default` is gone from the capability, and so is the plugin** (`src-tauri/capabilities/default.json`, `src-tauri/src/lib.rs`, `src-tauri/src/store_io.rs`, `src-tauri/Cargo.toml`, `package.json`). The audit called it the widest line in the capability file, and it was: the plugin's `load` took a full path from the webview and resolved it with `PathBuf::push`, which **replaces** the base directory when the argument is absolute (verified by reading `tauri-2.12.3/src/path/mod.rs` and by running the two `push` cases through `rustc`: `/etc/passwd` stays `/etc/passwd`, and `../../etc/passwd` is not normalised) — so any script in the webview could address any JSON file the app could. The four `store_io` commands validate the name to one path component ending `.json` under the app data directory (plus `finding-bodies/<uuid>.json`), and `scripts/capability-scope.test.mjs` asserts the capability, the imports, the plugin registration, the crate and the name shape — a live webview-denial assertion needs a running Tauri app, which the suite has not got. `docs/SECURITY.md` now lists the store files and the OCR cache under "what stays local" — the four classes of local text the review found it missing — and says the plaintext mirror is not a dead end.
- **A finding's body lives beside the index, one file per finding** (`src/lib/finding-bodies.ts`, `src/lib/finding-store.ts`, `src/lib/json-store.ts`). At the store's caps — 5,000 findings with 20,000-character bodies — the record was ~104 MB and *every* flush rewrote all of it: keeping one answer reserialised the four thousand others. The bodies now go to `finding-bodies/<id>.json`, written before the index and stripped from it, so a body edit costs one ~20 KB file plus the index; the findings flush also waits 1.5 s instead of 400 ms. Measured in `src/lib/store-write-amplification.test.ts`: 500 findings at the per-document cap with full bodies are a 196 KB index beside 9.98 MB of bodies, and the flush that keeps one more answer writes **216 KB — 2.1 % of the store** (was 100 %, and ~104 MB at the total cap). Old files keep loading: an inline body in a document this session has not opened is left exactly where it is and moves out the first time its document is opened.
- **The plaintext API-key mirror has a way out** (`src/lib/settings.ts`, `src/components/SettingsDrawer.tsx`). A mirror is written when the keychain refuses a key, and until 20.0 nothing ever offered it again: `readPayload` skipped the migration once the payload was v3, `loadApiKey` returned the mirror without asking, and re-saving the same key passed no key argument — the only exit was typing a *different* key. Now the mirror is offered again when Settings opens (the explicit action, where a system prompt is expected) and on the next successful keychain write; it comes off the disk only once the keychain has read it back, and a keychain holding a *different* key is never written over. Covered by four tests in `src/lib/settings.test.ts` (keychain refuses, then allows: mirror → keychain, gone from disk; the key itself is never logged or returned).
- **Every sentence of an answer has a state, and the line under it counts sentences** (`src/lib/answer-sentences.ts`, `src/components/MessageAssistantFooter.tsx`; `src/lib/answer-levels.ts` deleted). The checks were local and free already, but they ran on citations: a sentence with no marker was in no count, and the footer's "N verified" divided by citations and hid until the answer settled. The answer is now split into the units a reader reads — prose sentences, list items, one table row — never inside code, math, a table or a citation's quote, and each sentence lands in one of five states (verified / check the page / not found / no quote / not checked), the worst marker deciding, so the line can never say verified while a chip shows ✗. Measured on the `ui:inventory` answer: the line counted 4 citations (`2 verified · 1 to check · 1 not found`) and now counts 3 sentences (`1 verified · 1 to check · 1 not found`) with the same 4 chips on screen, and `ui:inventory` asserts exactly that. The `!live` gate is gone, so the counts land as the chips check — "3 checking" included.
- **A sentence with no marker is never verified, and says so** (`src/lib/answer-sentences.ts`, `src/lib/trust-text.ts`). "Not checked" is the word for the silence that used to be nothing; the only local evidence an uncited sentence can be given is its numbers, read against the passages the answer's own located citations rest on, recorded per sentence and reported by the eval's sentence columns — never as a verification.
- **A quote too short to check has its own state** (`src/lib/citation-check.ts`, `src/lib/trust-text.ts`). Under `MIN_QUOTE_CHARS` the check folded into `unchecked` → `none`, so the reader saw nothing where the reason was "too short": `tooShort` now carries "太短，无法核对" / "Too short to check against the page" into the chip's title, the CSV's Checked column and the sentence's state. Boundary-tested at 5 vs 6 folded characters.
- **The reader's model verdict reaches the exports, labelled as the model's** (`src/lib/answer-tables.ts`, `src/lib/export-brief.ts`, `src/lib/trust-text.ts`). A citation the reader asked their model about carries the verdict beside the local check — in the CSV's sources cell and the brief's entry line, always through `cite.review.*`, the words the chip shows — so a model's reading is never filed as a local one. Only `contradicts` moves anything, downward; the lookup is the exact (claim, quote) reviewed, and nothing is guessed.
- **`keep-verified` reads the same sentence table** (`src/lib/answer-sentences.ts`). What "Keep the verified sentences" writes is exactly what the line counted as verified: a sentence one of whose quoted markers failed is not kept (a table row only as verified as its least-verified cell), a sentence the model contradicted stops counting and stops being kept, and the equality is asserted in `src/lib/answer-sentences.test.ts`. The fixed prompt prefix is untouched: **8,925 B / 9,000 B** — "not checked" needs no model. Snapshot re-recorded: `copyKeys` **473 → 479** (`cite.tallyNone` deleted with the last of the citation-denominated wording), `cssLines` **6,003 → 6,011**, `srcLines` **39,996 → 40,004** — no surface came back.
- **Answers and their sentence states live in the page margin** (`src/features/preview/page-gutter.ts`, `PageGutter.tsx`, `src/lib/page-citations.ts`, `src/lib/citation-check.ts`). While the panel is closed the page's outer margin is the column: the sentences of answers that cite the page — each with the state of its evidence, in the five words 20.0 already uses — the findings placed on it, and the reader's own marks, every card anchored at the passage it is about and pushed just below the one before it when they would collide. Up to 12 of each kind per page stay in the column; struck or superseded findings, anything past those caps, and the whole answer stay the record's. A sentence citing no page has no page to live beside: its "not checked" stays in the line under the answer. The dots are unchanged for the panel-open state.
- **The margin column reserves width only while the panel is closed, and it arrives with the panel's own movement** (`src/features/preview/PageScroller.tsx`, `src/styles/preview.css`, `src/App.tsx`). The reserve is the scroller's own right padding — 24px open, 188 of the 240px band closed (the collapsed panel's dock sits inside the band) — so the page is laid out in what is left and keeps its left edge: **911px → 1,120px at 1440** (the review's 1,096 assumed a pane without the dock; measured, it is 1,120). The padding is transitioned with the panel's width and read back for the fit per frame, so the page grows as the panel leaves instead of narrowing first. `ui:inventory` asserts both widths and that each page's canvas is exactly as wide as its slot.
- **The fit-width cache key names the scale and the reserve; a scale change keeps the reader's place by ratio** (`src/lib/pdf.ts`, `src/features/preview/page-layout.ts`, `src/features/preview/PageSlot.tsx`). The key was the container width alone while a cached bitmap is painted back at its own inline size, so a bitmap rendered at another scale was reused and clipped by the page slot's `overflow: hidden`: measured with a mixed-orientation PDF, after a landscape page was measured the old key gave slot 704 / canvas 911; now 704/704. A scale change (the column opening, a landscape page, ⌘±) anchors by page *and* ratio — same fraction of the same page, drift under a line — instead of the page's top. Dead `fitScaleCache` deleted. Budget re-recorded in the commit that added the surface: `copyKeys` **479 → 480**, `cssLines` **6,011 → 6,095**, `srcLines` **40,004 → 40,717**; nothing else moved.
- **A margin card the collision rule pushes down draws a tie to its passage, its excerpt ends at a word, and it says the sentence's own state** (`src/features/preview/PageGutter.tsx`, `src/features/preview/page-gutter.ts`, `src/lib/trust-text.ts`, `src/styles/preview.css`). Three defects found by looking at the batch's own capture: the mark card sat at 27.2 % of the page while its line is at 17.8 % (≈135 px) with nothing saying where it came from — `COLUMN_MIN_STEP` still pushes cards apart, and a card the push moved now draws a hairline at its own left edge from the passage's place to the card's top, with a tick across the gutter at the passage end (a card at its passage needs none; a card whose passage cannot be located keeps starting at the page top). The card's words were clipped mid-word with no ellipsis: the excerpt is cut at a word boundary at 64 characters with an ellipsis, and the stylesheet's `-webkit-line-clamp: 3` is the backstop for text with no spaces to cut at. And the answer card said the citation check's own `found` (`shortKey`, the CSV's label) where the reader's words are the sentence's state: `stateKey` maps the six states to the keys the chip's headline and the footer's tally already use (verified / check the page / not found / no quote / not checked, plus too short and not checked yet), so no internal status can reach the column. Clicks re-checked in the browser: an answer card opens the panel with the turn focused, a finding card selects its finding, a mark card opens its note. Budget re-recorded in the commit that raised it: `cssLines` **6,095 → 6,124**, `srcLines` **40,717 → 40,857**.
- **A tie keeps its own lane and wears its card's ink, and its passage end is the loud end** (`src/features/preview/PageGutter.tsx`, `src/features/preview/PageGutter.test.tsx`, `src/styles/preview.css`). The tie a pushed margin card draws (the entry above) was re-cut after looking at the first capture's own 1:1 crop: two ties in the crowded three-card margin shared the card's own edge 1px apart and read as one dashed line, and the foot at the passage end — a 1px hairline in `--text-muted`, 3.8:1 against the strip — faded into the background, so where the tie came from was not legible. The free margin left of the cards is 14px (`--tie-gutter`, `--space-md + --space-sm`) and the page's ties take three 2px lanes 4px apart, ranked by the passage each comes from (unchanged: the topmost passage takes the lane nearest the cards), so two ties sit 6px apart — in the re-capture's pixels the lanes are 12 device px apart with 8 device px of strip between them, and every lane ends at or before the cards' left edge (device x 2428), so no card can cover a tie. The tie is drawn in the card's own ink — the classes the card's border already carries (`gutter-note-mark`, `gutter-note-finding`, the state classes) — measured against the strip's own pixels (#151519): violet **4.3:1**, highlighter **10.2:1**, the state-less fallback **7.1:1**, where the old hairline was 3.8:1 — and the tick now ends in a 6px cap at the page's own edge, so the foot visibly leaves the page. A card at its passage still draws none, a card whose passage cannot be located still draws none, and two ties from one passage still share the one tick; the unit test now pins that each tie carries the ink class of the card it came from. Budget re-recorded in the commit that raised it: `cssLines` **6,124 → 6,179**, `srcLines` **40,857 → 40,949** — no surface came back.
- **The OCR evaluation's record is this run — date, commit, median and p90 — and every gate passes** (`eval/README.md`). The section carried 14.0's figures and one time number with no method, no date and no commit ("Median 2.2 s"), five versions after 19.0 changed OCR's scheduling. Re-measured 2026-10-15 on the 20.0 tree at commit `cdd9684`, all 51 corpus pages recognised fresh (`rm -rf eval/out/ocr eval/out/ocr-300` first — the caches store each page's time): accuracy unchanged (the recognition path has not moved since 14.0) — 99.1% English (229/231), 87.8% Chinese (79/90), 84.1% corpus (557/662), 1 altered quote of 1,997 wrongly located (0.05%) — and the time is now per resolution with a stated method: 200 dpi **2.49 s median / 4.90 s p90**, 300 dpi **3.46 s / 4.17 s**, all 51 pages **2.49 s / 4.89 s** against the ≤ 5 s median floor. The reproduction commands and the floors are in the section.
- **A sweep that stops with pages unread leaves a terminal state instead of a line that vanishes** (`src/document/index-queue.ts`, `src/features/preview/ReadingLine.tsx`, `src/i18n/locales/*.json`). The reading line had two states — reading, and gone — so after Cancel the reader could not tell a stopped pass from a line the app had lost, and a sweep that ran into its page cap disappeared the same way. `readingProgress` now returns `{ state: "stopped", read, total, left }` whenever a sweep stops with pages left: the reader's cancel is recorded the moment it is clicked, the cap (50 pages read of a longer document) when the pool drains, and the line draws "已读 n/N，剩 m 页按需" / "Read n of N — m pages left, read on demand" with no Cancel button, until the document is closed or another sweep replaces it. A sweep that read everything it had to still draws nothing. No new surface, no setting: two catalogue keys and the state the queue already had, extended. Tests: `src/document/index-queue.test.ts` (cancel and cap both leave the state; a new sweep and a close clear it) and `src/features/preview/ReadingLine.test.tsx` (the stopped line renders, the button does not). Budget re-recorded in the commit that raised it: `copyKeys` **480 → 482**, `srcLines` **40,949 → 41,036** — the state's own two keys and its code; no surface came back.

## [19.0.0] - 2026-10-14

Fewer things, done deeper. 18.0 made every surface good; this release makes there be fewer of them — and it pays the structural debt that made "delete a surface" a three-file change.

The complexity is now a number with a gate. `npm run check:budget` measures eight things (surfaces a reader sees, tab stops, palette commands, scan controls, settings rows, catalog keys, CSS lines, source lines) against `scripts/complexity.snapshot.json`, so a surface that comes back has to be argued for in a diff. Measured, before → after:

| | 18.0 | 19.0 |
|---|---:|---:|
| surfaces a reader sees | 18 | **15** |
| tab stops (sidebar / panel / settings) | 8 | **7** |
| palette commands | 14 | **12** |
| scan controls | 4 | **2** |
| settings rows (Advanced closed) | 6 | **5** |
| catalogue keys | 483 | 473 |
| CSS lines | 6,005 | 6,003 |
| non-test source lines | 37,680 | 38,564 |

**Two of those missed their targets and the CHANGELOG says so**: the copy-key target (≤440) and the CSS target (≤5,600) were not reached — the reading surface below is net-new code, and the source count rose by 884 lines rather than falling. What fell is what a reader sees.

**The structural debt, paid.** `ChatPanel` was 934 lines with 35 props; it is 245 lines with 12, and `MessageList` / `MessageRow` / `Composer` (each tested) hold what left. The 30-field session context with one consumer is gone — `SessionProvider` became `useWorkbench`, called directly, returning three groups and 20 fields, and `useSession` has zero call sites. `useDocAgent` returns three things instead of nineteen. And the eleven module-level caches that were torn down by a hand-written list — the list that had to be right in three places or the previous document's text leaked into the next — are registered with a `DocumentScope` that creates and disposes them, with the regression test this bug class has earned: open A, open B, and assert A's text, marks and findings cannot appear under B.

**The subtraction.** One header instead of two: the document toolbar and the panel header were two 40px strips with nine controls; there is now one strip with the file name, the position, the panel's tabs and a single overflow (`WorkspaceHeader`). One search instead of two: the panel's own find bar is gone, and ⌘F opens one overlay with two sections — this document, and this conversation. The follow-up row under settled answers is gone, and so is the generator behind it (and `coverage.ts`, which only it reached): asking has two entries now, the composer and the selection popover. The Marks sidebar is gone — marks live in the page's margin as gutter dots and in the record, which is the document's ledger, and the page sidebar is two tabs instead of three. Scanning has two controls instead of four (local OCR, and cloud pages Off / Auto / All — All is the whole-document scan with its confirmation). Settings shows five rows with Advanced closed; the screenshot toggle and the text cache moved into Advanced, and "Reading follows the assistant" came home to the Reading group.

**The reading surface.** A page gutter: marks (yellow), findings (violet) and answers citing that page (indigo) appear as dots in the page's outer margin, hover for a note, click or Enter to go there, with zero layout shift for the page. Four movements are animated now — the panel opening, an answer arriving (FLIP: the list does not jump), list rows being added and removed, and the gutter appearing — and every one of them is instant under `prefers-reduced-motion`, asserted rather than assumed. And OCR can be watched: a quiet "Reading page 3 of 12" line in the preview chrome, cancellable, with the raster never waiting on recognition (a render-idle gate keeps the reader's painting ahead of the OCR's).

**Made correct rather than added.** `prefers-contrast: more` and `forced-colors: active` have real token sets in `tokens.css` — the first two contrast modes this app has ever had — and the CSS hygiene check parses both and requires every forced-colours value to be a system colour. The keyboard now reaches everything: the record's entries and their controls, the answer actions, the gutter dots, the settings groups, the search hits, and the tab strips answer arrow/Home/End keys; two focus-order tests walk the record panel and the page margin.

### Added

- **`scripts/complexity-budget.mjs`** (`npm run check:budget`) and `scripts/complexity.snapshot.json`: the eight-number budget above, with `--update` as the only way up.
- **`scripts/complexity-budget.mjs`'s definitions** in its header — a metric that can be redefined is a metric that can be met.
- **The page gutter** (`features/preview/PageGutter.tsx`, `page-gutter.ts`, `lib/page-citations.ts`).
- **`DocumentScope`** (`src/lib/document-scope.ts`), `useWorkbench`, `useChatSend`, `useFlipRows`, `MessageList`/`MessageRow`/`Composer`, `WorkspaceHeader`, `ReadingLine`, `render-idle`.
- **High-contrast and forced-colours token sets**, and their checks.

### Changed

- **⌘F searches one surface with two sections**; the conversation's own bar and its search branch are gone (`Alt+↑/↓` navigation stays exactly as it was).
- **One header strip**; the page sidebar and the zoom presets are in its overflow, every shortcut unchanged.
- **Cloud pages: Off / Auto / All**; the palette's scan-all entry is gone, the composer banner's contextual action stays.
- **Marks** are read and reached from the record panel and the page margin.

### Removed

- `src/session/SessionProvider.tsx` (679 lines) and its context.
- `src/components/MarkSidebar.tsx`, `src/components/ConversationSearchBar.tsx`, `src/components/ZoomStepper.tsx`, `src/lib/follow-ups.ts`, `src/lib/coverage.ts` and the panel header with them.

### Notes

- Perf budgets all hold with the merged header (boot 221ms, 120-page open 611/724ms, scroll and stream 16.7ms frames, thumbnails 463ms through the menu, 100-turn session 653ms), and the DOM invariants are green.
- The forced-colours screenshot is Chromium's emulation with the system light palette, not real Windows High Contrast — the same caveat the review records.
- The plan's own numbers that were not met are in the table above; nothing else in the 19.0 acceptance was skipped.


## [18.0.0] - 2026-10-14

The workbench becomes a reader. 17.0 made the answer a piece of reading; this release makes the app one — a first run that asks for one decision, a settings surface of three groups, chrome that leaves when you are reading, a cost line under every answer, and the first performance budgets the project has ever had.

The five things this was set against, and what each one measured before and after:

**Configuration was six clicks and three concepts.** A new reader now gets one page: three provider tiles, one key, one button. The model is chosen from the provider's preset table, the scan model is not a concept they meet, and "Start reading" saves, activates and opens the file picker — editing and using are one action, so "Set active" and its second vocabulary are gone. Settings collapsed from four tabs and 34 controls to one surface in three groups (appearance, reading, assistant) with every expert field (provider, endpoint, scan model, thinking, connection test) behind the assistant's Advanced disclosure. The store was rewritten around a v3 payload: one migration instead of a ladder that ran on every read, a cleared key as a `null` tombstone rather than a second map, and a plaintext mirror only where the keychain refused the key. `settings.ts` went 763 → 613 lines and its compat block from ~457 → ~130.

**The presentation layer was twelve hand-written protocols.** Five modals, two confirms and a popover now use Radix (`Dialog`, `AlertDialog`, `Popover`), which owns Escape, backdrops, focus trapping and restoration, `aria-modal` and the scroll lock; `useOverlayLock`/`useFocusTrap` went from 12 direct call sites to 0, and hand-written `<button>` reasons from 49 to 18. Nine empty states became one component, fifteen row renderings became `ListRow`, eight status treatments became `StatusLine`'s three roles, two hand-copied tab strips became `Tabs`, and every raw z-index became a token. React Compiler is on (through the Rust transform `@vitejs/plugin-react` 6 documents for Vite 8), so the memo boundaries the codebase maintained by hand are the compiler's job now.

**Cost was invisible and paid in the wrong unit.** Every answer now carries one line — pages, steps, tokens in/out, cache hits, scan calls — under the existing footer, with a preference to hide it. The fixed prefix every request re-sends went **11,141 → 8,925 bytes** (system prompt 4,041 → 3,248; tool block 7,100 → 5,677) by dropping the `path` argument from the three schemas that still had it, pruning the JSON-Schema scaffolding that decides nothing (`$schema`, integer sentinels), and tightening every description and the system prompt without losing a rule. It is now a test: the prefix may not exceed 9,000 bytes. The read budget is charged in **estimated tokens** (50,000 per run) instead of UTF-16 characters, which is what had been giving a Chinese document about three times the token ceiling of an English one — with a parity test for it. OpenAI requests mark the system message with `prompt_cache_breakpoint`, verified on the wire. Vision renders at 1,024px/q0.80 by default (1,568px kept for pages OCR read poorly), the opt-in "attach current page" sends JPEG instead of a lossless PNG, both scan budgets dropped (50/20 → 20/10), and the on-view prefetch is attributed to the document instead of vanishing.

**Performance had never been measured.** It has now, and it was healthy where the reader lives: boot 258–336ms to interactive, a 120-page document open at 589–685ms to first raster, scrolling and streaming at 16.7–16.8ms frames with no long tasks, 100 turns of history rendering in ~660ms. `scripts/perf-probe.mjs` is those measurements as nine scenarios and twenty budgets, run in CI — including a 500-page search, a 100-turn session and a scan-shaped document whose text layer is the local OCR path. What the probe does not measure (WebKitGTK, WebView2, a real window, a provider's own latency) is written at the top of the file rather than implied away.

**Immersion was simply absent.** There is a **paper** theme (a warm page under warm chrome) and a reading text scale that multiplies the prose and nothing else. **Zen** (⌘⇧F, or the palette) hides the rail, the toolbar and the panel, leaves the page, a reading-progress hairline and one floating "Ask about this document…" pill, and restores exactly what was there. The window asks for real material — macOS vibrancy, Windows Mica — and a theme-matched window background so a launch is not a flash of the wrong colour; where the platform has no equivalent (Linux, the browser harness) nothing happens and every surface stays opaque.

### Added

- **A setup page** for an unconfigured app, and the assistant's Advanced disclosure for the rest (`SetupAssistant`, `AssistantSettings`).
- **A usage line** under every settled answer (preference: "Show cost per answer"), with `cachedInputTokens`, pages read, steps and scan calls.
- **`scripts/perf-probe.mjs`** (`npm run perf`) and a CI job: nine scenarios, twenty budgets, JSON report in `.perf/`.
- **A prefix budget test**: the system prompt plus all tool definitions may not exceed 9,000 bytes.
- **A token-based run budget** (`estimateTokens`, 50,000 per run) with an English/Chinese parity test.
- **The paper theme**, the reading text scale, and **Zen** (⌘⇧F).
- **Window material** (`setEffects`) and `setBackgroundColor`, gated on `data-material` so unsupported platforms are unchanged.

### Changed

- **Settings** is one surface in three groups; the AI Provider tab, its footer, the unsaved-changes confirm and the connection chip are gone.
- **Overlays** are Radix primitives behind `ui/Modal` and `overlays/ConfirmDialog`; `EmptyState`, `ListRow`, `StatusLine` and `Tabs` replace the per-feature copies.
- **The tool prefix**: `path` dropped from the three schemas that had it, JSON-Schema scaffolding pruned, descriptions and the system prompt tightened — behaviour unchanged, pinned by digests.
- **Vision defaults**: 1,024px/q0.80, JPEG for the attached page, sweep 20 pages, 10 per question.
- **`settings.ts` v3**: one migration (`migrateToV3`), `keys` map with `null` tombstones.
- **`ui-shots`/`ui-inventory`**: the settings gate counts the single surface and asserts the assistant group is on it.

### Fixed

- **⌘⇧F no longer opens the document search as well as Zen** — the search chord (and the conversation's) now requires that Shift is not held.
- **A modal's container was applied to Radix's overlay** while converting: the panel became a normal-flow child of the portal, at the top-left of the window and under the scrim. `Modal` now wraps the overlay and the content in the app's own container, and one `.modal-scrim` rule replaced five backdrops.

### Notes

- Not done, and deliberately: `ChatPanel`'s 34 props and 935 lines, the 30-field session context, motion for the panel and answer insertion, and the page-gutter notes. Each is recorded in the review's §2.3/§2.5 and remains the next release's first work; the measured acceptance for them is in `docs/reviews/2026-10-14-pagewise-v18-next-major-review.md` §4.
- The macOS/Windows material is **unverified on a real machine** — this release was built and tested on Linux, where the correct behaviour is "no effect, opaque surfaces". The code is written so that is the only thing Linux can do.
- `eval/README.md`'s corpus numbers are still the 14.0 record; nothing in this release changed them.


## [17.0.3] - 2026-10-14

The macOS app opens again. The cause was mine, and it was in the entitlements: the signature carried `keychain-access-groups`, which is a *restricted* entitlement — it needs a provisioning profile and a Team ID. An ad-hoc signature has neither, so macOS kills the process at launch and the Finder says **"the application can't be opened"**. Nothing runs, so nothing writes a crash log, and the message looks like the signing problem it is not.

The entry had been in `Entitlements.plist` since 0.2.0 and was inert for four years: unsigned bundles carry no entitlements at all. 17.0.1 began signing the bundle — the fix for the "is damaged" message — which is what finally put the entry into a real signature. Two different failures, one week apart, both reading as "macOS will not open this".

### Fixed

- **`keychain-access-groups` is gone from the entitlements.** It was never needed: `keyring`'s macOS backend uses the file-based login keychain (`SecKeychainAddGenericPassword`), which is per-user and takes no access group — those exist for sharing items between apps of one team. The value that shipped was the literal `$(AppIdentifierPrefix)com.hxddh.pagewise`, because an ad-hoc signature has no App ID prefix to substitute.
- **`com.apple.security.cs.disable-library-validation` is added**, the documented companion for an ad-hoc build under the hardened runtime: library validation matches loaded libraries against a Team ID that an ad-hoc signature does not have.
- **`scripts/check-entitlements.mjs` fails the build on a restricted entitlement** (`keychain-access-groups`, `com.apple.developer.*`, `application-identifier`, `application-groups`, `aps-environment`, `get-task-allow`) and on a missing ad-hoc requirement. It runs in the `prebuild` chain, so it is checked on every platform on every build, not only where the mistake shows up — on a reader's Mac. Verified to fail on 17.0.2's file, naming the key.
- `docs/RELEASE.md` and the plist's own comments record the rule: with `signingIdentity: "-"`, the entitlements may only contain switches any signature can carry, or the project must move to a Developer ID.

### Notes

- Readers on 17.0.1 or 17.0.2 can test the diagnosis without waiting for this build: `codesign --force --deep --sign - /Applications/PageWise.app` re-signs the installed copy with no entitlements, and the app opens if this is the cause.
- Ad-hoc signing is still not notarization: the first-launch approval (`xattr -dr com.apple.quarantine`, or Privacy & Security → Open Anyway) still applies, once per version.

## [17.0.2] - 2026-10-14

macOS ships one build for both architectures. 17.0.0 and 17.0.1 published an arm64-only `.dmg`, which on an Intel Mac cannot run at all — and macOS reports that as *"the application cannot be opened"*, the same shape of message as the signing problem 17.0.1 fixed, which is how two unrelated causes came to look like one.

### Changed

- **The macOS bundle is universal** (`--target universal-apple-darwin`, one `PageWise_<version>_universal.dmg` for Apple Silicon and Intel). The release job adds the Intel Rust target; its bundles live under `src-tauri/target/universal-apple-darwin/release/bundle`, and both `verify-bundle-version.mjs` and the workflow's collect step now search either root.
- The README's install table names the universal asset, and `docs/RELEASE.md` records why one artifact beats two here.

### Notes

- Built and verified on the macOS runner: the executable reports `Mach-O universal binary with 2 architectures`. It cannot be built from the Linux development machine.

## [17.0.1] - 2026-10-14

The macOS build is signed now — ad-hoc, which is what a project without an Apple Developer certificate can do, and the difference between "unverified developer" and "damaged".

17.0.0's `.app` carried no signature at all. Verified from the published artifact: no `Contents/_CodeSignature`, nothing for `codesign --verify` to check. On Apple Silicon a downloaded app with no signature is not reported as coming from an unverified developer — it is reported as **"PageWise is damaged and can't be opened. You should move it to the Trash."**, which no right-click clears. That is the message 17.0.0 produced.

### Fixed

- **The macOS bundle is ad-hoc signed** (`bundle.macOS.signingIdentity: "-"`, Tauri's supported option for this case). The download now gets the ordinary unverified-developer prompt, whose way through is documented: right-click → **Open** before macOS 15, or **System Settings → Privacy & Security → Open Anyway** from macOS 15 on.
- **The install instructions name the symptom.** `README.md` now quotes the "damaged" message, gives the one-line `xattr -dr com.apple.quarantine` fix, says how to check the download is intact (`codesign --verify --deep --strict`), and stops recommending right-click → **Open**, which macOS 15 removed.
- `docs/RELEASE.md` records why ad-hoc signing is not optional on Apple Silicon and exactly what notarization would need to remove the prompt (certificate, four secrets, `APPLE_SIGNING_IDENTITY`).

### Notes

- Ad-hoc signing is exercised on the macOS runner — `codesign` runs as part of bundling, and the release job fails if it does not. It cannot be verified from the development machine, which is Linux.
- Notarization is still not wired. Until it is, every macOS download needs the one-time quarantine step, and the README is where that lives.

## [17.0.0] - 2026-10-14

The answer is a piece of reading, and asking starts on the page.

16.0 cut the interface in half. This release makes what is left readable. The answer's column opens at 420px instead of 360 — 395px of prose a line, not 335. Its headings step: `h1`/`h2`/`h3`/`h4` were all `font-size: 1em`, so a `##` section the prompt asked the model to write arrived as bold body text. Tables are ruled: the prompt requires a Markdown table for list and compare questions, and there was no `.markdown table` rule anywhere in the app — the record panel had one, the answer did not. Tool steps move under the answer once the answer exists, "Copy"/"Keep" are 12px at 7.5:1 rather than 11px at 3.96:1, and the keyboard line under the composer is said once rather than forever.

Asking from the page finishes at the page: selecting a passage and pressing **Ask about this** now leaves the caret at the end of the quoted text in the composer, so the next keystroke is the question. ⌘+ / ⌘− / ⌘0 zoom the document, `j`/`k` scroll it, and the panel opens with a 160ms movement instead of appearing.

Under the surface: one JSON-store skeleton instead of seven copies, one trust vocabulary instead of four, 29 dead exports and 6 dead CSS rules deleted — and the CSS gate that reported "0 defined but never applied" for two releases while `.doc-name` and `.doc-meta` had no markup behind them, because a test fixture's `/doc-${i}.pdf` was read as a class prefix.

### Changed

- **Answers are set as reading.** A reading scale in `tokens.css` (`--text-read-display/title/subtitle`, ~1.1 apart) drives `h1`–`h4`; lists get item rhythm and their markers quieten; `hr` and `blockquote` get rules of their own; tables are border-collapsed with a filled header row, 1px row rules, tabular numerals in numeric cells (detected in the renderer, since CSS cannot see them) and a wrapper that scrolls sideways instead of the panel doing it. A heading opening an answer carries no space above it.
- **The assistant column opens wider, and can go further.** Default 360 → 420px, ceiling 480 → 640px (`useResizeWidth.ts`), so the default answer is 395px of prose and a reader who wants a full column can reach the 68ch cap. Dragging the divider is exempt from the new width transition, which would otherwise make it trail the pointer.
- **Provenance moved under the answer.** Settled messages draw their tool steps after the text; a live run keeps them where the progress is. Segment keys survive the reorder, and the scroll container's anchor holds the reader's place through the one reflow.
- **Asking from a selection ends in the input.** `ChatPanelHandle.focusComposer` places the caret at the end of the draft, and `askAboutSelection` requests it (queued one frame so a closed panel has mounted).
- **Keyboard.** ⌘+/⌘−/⌘0 zoom (fit-width on 0), `j`/`k` scroll a viewport at a time.
- **One name for reading pages with no text.** The banner's action and the palette command were "Read these pages" and "Read the unscanned pages"; both are now **Read pages with no text** (读取没有文字的页), and the note the model is given quotes the same name.
- **Settings speak to the reader.** The two longest explanations (attached page image, cloud reading) were written for the person who wrote the app; both are rewritten in plain language in English and Chinese.
- **Contrast and size on the text a reader reads.** `--accent-text` (6.5:1 dark, 6.4:1 light) replaces `--accent` (4.07:1) for links inside sentences and for active tab labels; `--finding-text` does the same for citation ink (4.23:1 on white light, 5.7:1); the citation chip takes `max(11px, 0.72em)`; the composer hint is 12px at 7.5:1 and disappears after the first send.
- **The empty conversation opens on the page in view.** The first suggestion is "What is on page 12?" for the page the reader is on, falling back to the document-level one.

### Fixed

- **`npm test` was red at 16.0.0.** `agent-stream-contract.test.ts` pinned `abort` directly after `tool-output-available`. The step that produced the tool result may close with `finish-step` first — present on one Node, absent on another, for the same code — so the test now asserts what must hold: `abort` is last, no `finish`, no answer text, signal released, and at most one such step close in that one place.
- **The dead-class scan was blind.** Its interpolation exemption came from anywhere in a file, so `/doc-${i}.pdf` in a test fixture registered "doc" as a class prefix and excused every `.doc-*` rule. Exemptions now come from class positions only, following one level into a local class list (`const classes = […]`), and four tests in `scripts/css-hygiene.test.mjs` hold the shapes apart.
- `.doc-name`, `.doc-meta`, `.doc-search`, `.tool-debug`, `.tool-fold-state` and `.tool-label` had no markup behind them; deleted.
- **`audit:ocr` could not pass, and had not since 16.0.** It waited for the page's status line to print "Read on this computer" — a sentence 16.0 removed when the line was cut to three states. It now waits for the result itself: the page's recognised text reaching the OCR cache, which is what the rest of the script inspects anyway and is independent of interface language. 9/9 again (first page read in 6.1s; confidence 95.5/95.8/95.8).
- The panel's collapsed state used `visibility: hidden`, which switched content off in the first frame of the new transition; it now fades.

### Internal

- **`src/lib/json-store.ts`**: the store skeleton (write lock, lazy handle, migration, dirty set, debounce, flush, forget-after-flush, test reset) that was copied into `allowed-paths`, `finding-store`, `index-store`, `mark-store`, `recent-files` and `chat/persist` — six byte-identical `withStoreLock` copies plus a renamed seventh in `preferences`, and a `flushMarkStore`/`flushFindingStore` pair that differed only in names. Net −317 lines across the seven modules; the B6/B7 data-loss tests pass unchanged.
- **`src/lib/trust-text.ts`**: one table for the trust reasons, read by the citation chip, the record, the CSV labels and the brief. `cite.*`, `record.trust*` and `table.status*` (25 keys) and both hardcoded `BRIEF_LABELS_*.trust` maps are gone; 40 of 41 reader-visible strings are byte-identical, and the four that changed said the same thing in two of the old families.
- **29 dead exports deleted** (`savePreferences`, `getActiveProvider`, `combineAbortSignals`, `summaryToMarkdown`, four unused `Icon*`, the `@deprecated` provider aliases, and more), with the collateral types and constants that existed only for them.
- **`ui:inventory` measures the reading surface**: column width, heading step, table rules, and the level of the labelled answer actions, alongside the 16.0 counts.
- **CI now runs `npm run eval` and `npm run ui:inventory`** — the 13.0–16.0 gates and the reader-facing counts were only ever run by hand. The eval job fetches the pinned third-party corpus (`eval:fetch`) the numbers gate was set on; without it the suite's floor fails on 121 honest claims instead of 179.
- **Dependencies**: `ai` 7.0.140, `@ai-sdk/react` 4.0.143, `@ai-sdk/openai` 4.0.93, `pdfjs-dist` 6.4.299 (text-layer measurement fixes from #21810/#22058 — the same span metrics the highlight layers are drawn from), `vite` 8.3.4, `vitest` 5.0.4, `playwright` 1.64, `jsdom` 30.1.2, `zod` 4.6.7, `lucide-react` 1.56, `@tauri-apps/api` 2.12.3, plugins; crates `tauri` 2.12.3, `pdf-inspector` 1.25.2, `keyring` 4.2.0 and the plugin set, via `cargo update`.
- `--chat-w` was defined in `tokens.css` and referenced by nothing; the column's width comes from `useResizeWidth` alone.

### Notes

- **Not in this release**, though 17.0's plan named them: the in-popover ask input (the selection popover still hands off to the composer), and the presentation-stack changes — Radix for overlays, `motion` for cross-element animation, React Compiler for memoization. Each is a structural change with its own risk; they are recorded, with their reasons, in `docs/reviews/2026-10-14-pagewise-v17-next-major-review.md` §7–§8.
- **Not verified here:** the macOS/Windows visual and input behaviour (window materials, IME in the composer, real-keyboard zoom chords), and `cargo test` on the release runners. `npm run eval`, the four `audit:*` scripts, `ui:shots` (13 shots), `ui:inventory` (10 invariants) and `npm test` (137 files, 1078 tests) all pass on the development machine.
- The eval's OCR suite reports its own median page time (a gate at 5000 ms); the CI runner may be slower than this machine, and that gate is unchanged.

## [16.0.0] - 2026-09-30

Half the interface, the same evidence. 13.0–15.0 made every answer checkable; this release makes the checking readable and fixes twenty defects a deep review found. Five of them gave a wrong verdict, and three could lose the reader's own work.

### Changed

- **Three levels instead of eight states.** A citation chip, the line under an answer, the record and a table's CSV now say one of three things: **verified** (the words are on the page), **check the page** (a number the passage does not state, a scan that may be misread, a page with no text), or **not found** (not on the page, or no such page). A glyph (! or ✗) says it without colour. The precise reason stays in the chip's title, the record line and the CSV. A model review that reads the passage as saying otherwise lowers a chip to *not found*; agreeing never raises one.
- **One way to export.** *Export…*, in the chat menu and the palette, opens a dialog of three: **Report** (the record and your marks, with the document's text on request), **PDF with evidence**, and **Conversation**. This replaces seven exports spread across three surfaces. *Export summary*, a billed regeneration of what the brief already said, is gone. A table's CSV stays under its answer.
- **Four buttons under an answer:** Copy · Keep · Regenerate · More. *Keep* keeps the verified sentences when there are some, else the whole answer. Keeping the whole answer, the table's CSV, asking the model to review and usage details are in *More*.
- **Eleven settings instead of twenty-one.** *Read pages in the cloud* is one control that sets both the background budget and the per-question allowance. *Text read from pages* is one row that clears both caches. PDF clarity is automatic, *follow the assistant* remembers its last state, and the OCR language follows the interface language.
- **The screens.**
  - Toasts appear at the bottom left, no longer over the panel's buttons.
  - The welcome text matches your state.
  - *Edit* on the last question shows on hover.
  - Copy and Keep carry their word.
  - The chat and record tabs are body size, and the record shows its count.
  - An empty conversation offers three suggestions.
  - Search has one close button and marks the words it found.
  - The palette lists every command, recent ones first.
  - The page status line says only *reading*, *check the page* or *could not read*, and nothing when the page is fine.
- **One word per concept:**
  - *assistant*, never *agent*;
  - 结论 for a finding throughout the Chinese interface;
  - one name for reading the unscanned pages, which is the banner's alone.

### Fixed

- **Wrong verdicts**
  - A decimal point ended the sentence: in `罚款为999.99万元` only 万元 was checked, so a wrong amount showed as verified.
  - A number opening a sentence was stripped as a list marker.
  - With two markers in one sentence, the second checked both halves and flagged a correct sentence.
  - `一亿五千万` was read as a trillion, and `二〇二五` as 5.
  - 万分之三 and 0.03% did not match, and neither did *30 percent* and 30%, a bare 万 or 亿, 半年 and 6 个月, or 每季度 and 3 个月.
  - Clause and section numbers were read as quantities.
- **Lost work**
  - A failed save followed by a document switch deleted the closed document's stored marks and findings.
  - Switching the OCR language overwrote the other language's recognised pages. The cache now keeps one section per language; 14.0 files are still read.
  - Old conversations were pruned in no order at all, because the store has none. They are now pruned by when they were saved.
- **OCR and checks**
  - One page timing out stopped both OCR workers and set off a timeout every 90 s. Only the hung worker is restarted now.
  - A citation found unreadable was never checked again, even after OCR was turned on or had read the page.
- **Assistant**
  - A read from a stopped run could tell the next run it already had a page it never saw.
  - A page range sent an already-read page again when it did not fit.
  - Reviewing citations kept making billed calls after the document changed.
- **Interface**
  - A chip on screen when a document opened crashed React (hook order).
  - Double-clicking a PDF with PageWise closed opened nothing. The launch's own file and macOS's open event are now handled, and a relative path from a terminal is resolved correctly.
  - A finding you had confirmed was left out of the evidence PDF when its number was doubted.
  - The brief could not be exported with an empty conversation.
  - ⌘[ and ⌘] were listed but did nothing.
  - The saved zoom never applied, and arrow keys on the divider also turned the page.
  - A search highlight followed into the next document.
  - *Back to answer* was offered for an answer that no longer existed.
  - A CSV cell starting with = + - @ could run as a spreadsheet formula.

### Internal

- **`eval/numbers.eval.ts`**
  - A new set of 17 answers is cut into claims exactly as the app cuts them, covering decimals, 亿/万, Chinese years, per mille, *percent*, a bare 万, halves, quarters, and clause and section numbers. 0 false alarms, 0 misses.
  - On the corpus: 0 of 179 honest claims and 0 of 32 reworded ones are flagged; 138 of 138 changed numbers are caught.
  - A changed clause or section number is no longer counted as a quantity.
- **`scripts/ui-inventory.mjs` (`npm run ui:inventory`)** counts what the running app shows: 4 buttons under an answer, 1 export entry each in the chat menu and the palette, a dialog of 3, 9 settings rows, and 3 citation levels.
- **`scripts/check-i18n-keys.mjs` (run by `prebuild`)** fails on a translation key no source uses, or one missing from a locale. 137 unused keys were removed.
- **Tests:** every fixed defect has a regression test that fails on 15.0.0's code (B1–B20 in `docs/reviews/2026-09-30-pagewise-v16-evaluation.md`).
- **Audits:**
  - `audit:citations` 15/15, `audit:tables` 9/9, `audit:claims` 10/10 and `audit:ocr` 9/9 pass with the three levels.
  - `audit:claims` also checks that a contradicting review lowers the chip.

### Notes

- **Not verified here:** file opening on a real macOS and Windows install (B15). The code path is unit-tested; the operating systems' own hand-off is not reachable from this environment.
- **Not measured here:** how the new wording reads to a model. `npm run eval:live` still needs an API key.

## [15.0.0] - 2026-09-29

A citation that holds, not only one that exists. Since 13.0, PageWise checks that the words an answer quotes are on the page it names. That leaves the most dangerous error unflagged: a real quote under a wrong claim. Examples are 24 months for 三十六个月, or 千分之三 for 万分之三. Such a citation was shown violet, as verified, which is exactly what makes a reader stop checking. Now it is caught.

### Added

- **A number the passage does not state is flagged.** Every citation whose words are found is also read against the sentence it supports. Inside a table, that is the cell. Each quantity in the sentence must be stated in the paragraph the quote was found in.
  - **Same amount, any spelling:** Arabic or Chinese numerals, upper-case amounts (肆佰叁拾陆万捌仟), 百分之 or %, and equivalent units (三年 is 36 个月, 436.8 万元 is 4,368,000 元).
  - **When it doesn't match:** the chip turns red, still marked as found. Its title names the number: *Found on page 3, but 24 in this sentence is not in that passage — check the page*.
  - **Everywhere else it shows up:** the answer's tally counts it, *keep the verified sentences* leaves it out, and the CSV marks it. The assistant is told on the next question which number did not hold.
  - **Findings in the record** get the same check. A finding whose number the passage does not state is shown as doubtful, drawn with a dashed underline on the page, and left out of the evidence PDF.
- **Ask your model whether each passage supports its sentence.** A new button under an answer sends each found citation to your own model: the sentence, the quote, and the paragraph it was found in. The model answers *supported*, *the passage says otherwise*, or *the passage does not settle it*, with a reason that quotes the passage. The verdict appears on the chip (✓, ✗ or ?) next to PageWise's own check, never in its place, because a model can misread too. It runs only when you press it. The button says how many short calls it will make.
- **Pages an answer did not read but your question points at.** Some questions ask for everything of a kind: *all*, *every*, *列出*, *哪些*, and so on. For those, and for answers laid out as a table, the first suggestion under the answer names the unread pages that match the question. It is ready to send: *Also read pages 14, 22 … and say whether they change the answer*. This runs locally and costs nothing.

### Internal

- **`eval/numbers.eval.ts`.** Every corpus sentence that states a quantity becomes a claim. Each is cited with a quote from that sentence and read against its passage by the app's own code:

  | Claims | Flagged | Gate |
  |---|---:|---:|
  | Honest | 0 of 199 | false alarms ≤ 0.5% |
  | Reworded (numerals as digits, months as years) | 0 of 32 | false alarms ≤ 0.5% |
  | One number changed | 157 of 167 (94.0%) | caught ≥ 85% |

  The changed numbers that were not caught are in diagram code lists, where the changed value also appears elsewhere in the same passage. By design, the check says "not in the passage", never "wrong".
- **`eval/coverage.eval.ts`.** Of the 36 evaluation questions, 9 would have read the wrong page first. For 6 of those 9, the suggestion names the right page (gate: 60%). The 3 misses are synonyms, such as 保修 in the question and 质保 in the contract.
- **`npm run audit:claims`** follows a scripted answer with one sound citation and one with a stray number through the chips, tally, keep-verified, model review and the next question's feedback. 9 of 9 checks pass. `audit:citations` still passes 15 of 15, and `audit:tables` 9 of 9.

### Notes

- **Not measured here:** how often a real model states a number differently from its source, for example by converting units or rounding (约 440 万). That is what decides how often the new flag appears on correct answers. Measuring it needs `npm run eval:live` and an API key. Until then, the gates above cover the corpus's own wording and the rewordings listed.
- **Not measured here: model review accuracy.** It is verified end to end with a scripted model. How often a given model's verdict is right is again for `eval:live`.
- **The model is told more on the next question.** Its feedback now also covers citations whose number did not hold, and it opens "…checked against the document and did not hold". This is part of the question, not the system prompt, so the cached prompt prefix is unaffected.

## [14.1.0] - 2026-09-29

What PageWise found can now leave PageWise with its evidence attached: in the PDF itself, for anyone with a PDF reader, and as a spreadsheet whose every row says where it came from.

### Added

- **Export the PDF with its evidence.** *Export PDF with evidence* (in the chat panel's menu and the command palette) writes a copy of the document with two kinds of annotations:
  - **Located findings.** Every finding in the record whose wording PageWise found on its page becomes a highlight over those words. Its note carries the claim and how it was checked, for example *Wording found on page 12 by PageWise*.
  - **Your marks.** Your marks go in with their notes: highlights over words, and outlines around regions, because a wash over a figure hides the figure.

  Any PDF reader shows them, so a colleague or counterparty sees the evidence without PageWise.
  - **Only what can be placed is written.** A finding whose wording was not found is left out, because a highlight claims the words are there. Marks made on an earlier version of the file are left out too.
  - **Your file is left as it is.** The copy goes to a new file you choose, never over the open one. Exporting again replaces PageWise's previous annotations in that copy and keeps everyone else's.
- **Tables whose every cell is cited.** Ask the assistant to list, extract, compare or tabulate something across the document, such as every payment term, all deadlines, or each party's obligations. It answers with a table: one row per item, and a citation in every cell whose value comes from the document. A value it could not find is shown as "—", never guessed. Each cell's citation is checked like any other, and the chips sit in the cells.
- **Export a table as CSV, with its sources.** The new button under an answer with a table saves it as a spreadsheet. Each row gains two columns: the pages it cites with what the check found there (*p. 3 found; p. 5 not found*), and how many of its quotes were found. Chinese opens correctly in Excel.
- **Keeping a verified table row keeps the row.** *Keep the verified sentences* on a table answer records each row as one claim, for example *Payment: Deposit · Amount: 30% · When: On signing*. A row is kept only when every quote in it was found, because keeping it puts every value in it into the record.

### Changed

- **The system prompt now asks for cited tables** when a question lists or compares items across the document.
- **The system prompt describes scanned pages correctly:** they are read locally first. The 14.0 prompt still said vision indexed them. Because the prompt changed, every reader's cached prompt prefix misses once, on the first question after upgrading.

### Internal

- **`eval/annotate.eval.ts`: does exported evidence land on its words?** It locates the corpus quotes and writes them with the app's own export code, through `eval/extract --annotate`. It then reopens the file with pdf.js and reads the annotations back through the same code PageWise uses to read other people's notes.
  - **Read back:** 629 of 629 annotations.
  - **The quote is the text under the highlight:** 626 of 629 (99.5%). The three exceptions are subscripts and a two-column signature block, whose words a reader copies in a different order.
  - **Found by measuring:** a highlight that starts exactly on the text baseline reads back as covering nothing in pdf.js. Highlights now reach a quarter of a line below the baseline, as any reader's own do.
- **`npm run audit:tables`** follows a scripted table answer through the chips, the CSV and the record (9 of 9 checks pass). **`audit:citations`** now also exports the kept sentence as evidence and checks that it is written on page 2 over its words, into a new file.
- **Saving files now shares one write-authorization check.** The save-as check behind `write_text_file` is shared with the new export command, with its rules unchanged.

### Notes

- **Signatures:** writing annotations rewrites the file, so a digitally signed PDF's signature does not survive in the copy. The original is untouched.
- **Encrypted PDFs** cannot be annotated, and the export says so.
- **Not measured here:** how reliably a real model fills a table completely and cites every cell. The format, the checks and the exports are verified end to end with a scripted model. Measuring real models is what `npm run eval:live` is for, and it needs an API key.

## [14.0.0] - 2026-09-29

Every page can be checked. 13.0 checked the assistant's citations, but only on pages with a text layer. On a scanned page every citation stayed grey, the quoted words could not be lit, search could not point at them, and reading the page cost a vision call. PageWise now reads scanned pages on your computer, with the position of every word, so a scan works like any other PDF.

### Added

- **Scanned pages are read on this computer.** A page with no text layer is recognised locally: free, private, and without an API key. The page on screen is read first, then the rest of the document in the background, two pages at a time. A page takes one to three seconds. What was read is kept per file, so reopening a scan (renamed or moved, too) starts where it left off. The page's hint says *Read on this computer · 96% confidence*.
- **Citations on scanned pages are checked.** A quote found among the recognised words is violet like any other, and clicking it lights the words on the scan. A quote *not* found gets a separate verdict. It is an amber chip that reads *Not found in the text recognised on page 12 — recognition may have misread it; look at the page*. It never shows the red *not on this page*: recognition can be wrong, and that sentence must not be. The assistant is not told such a citation failed. Findings in the record get the same treatment.
- **Search hits and region marks work on scans.** A search hit on a scanned page is highlighted where the words are. A rectangle drawn on a scan carries the recognised words inside it.
- **Settings → Scanning** gains *Read scanned pages on this computer* (on by default), the recognition language, and the size of what has been recognised, with a button to clear it. The recognition language can follow the interface, or be English, or Chinese + English. Chinese is read at a higher resolution, because at the usual one its strokes merge.

### Changed

- **The vision model is now the fallback, not the default, for scans.** Only a page local recognition could not read, or read with low confidence (under 70%), is offered to it, and still only within the budgets you set. A scan whose pages read well costs nothing. The automatic budget and the per-question allowance now count only vision calls. *Scan all unscanned pages* reads each page locally first and bills only the pages that still need it.
- **Without an API key the background reading carries on.** Before, a missing key stopped the scan sweep. Now only the vision fallback stops.
- **Looking at a page no longer pays to improve it.** Turning to a page that local recognition read poorly does not send it to vision; asking the assistant about it can, within the question's allowance.
- **The assistant is told when a page's words were recognised from a scan**, and asked to quote them exactly as given, since that is what its citations are checked against.

### Fixed

- **A page rendered for the vision model while a document was opening could hang forever.** The document it was drawn from was replaced underneath it, and pdf.js leaves a render on a replaced document pending. Such a render now notices and starts again, for vision and for local recognition alike.

### Internal

- **`eval/ocr.eval.ts`: citations on scanned pages, measured.**
  - **Setup.** Every corpus page is rendered to an image and read by the same engine, models and word mapping the app ships. The quotes are the ones the text-layer suite uses.
  - **Gates:**

    | Kind of page | Located | Gate |
    |---|---:|---:|
    | Single-column English | 99.1% | ≥ 95% |
    | Chinese prose | 87.8% | ≥ 85% |
    | Whole generated corpus | 84.1% | ≥ 80% |
    | Altered quotes wrongly located | 1 of 1,997 | ≤ 1% |

    The median time per page is 2.2 s (gate ≤ 5 s).
  - **Reported, not gated.** Two-column pages locate 78.0%, table cells 68.7%, and the fetched documents 65.6%, including a real 1860s scan. A quote missed there is shown as unconfirmed, never as absent.
  - **Two decisions came out of measuring.** The first was to keep words the engine doubts. Its confidence is badly calibrated: `developers’` and `存储、` both came back at 0, read correctly, and dropping such words cost 9 points in Chinese. Only doubtful words with no letter or digit in them are dropped now. The second was to read Chinese at 300 dpi, which gained 9 points.
- **`npm run audit:ocr`** re-makes the harness document as a scan and opens it in the production build, with the app's Content-Security-Policy on every response. It follows one answer end to end, and checks each of these:
  - the recognition engine loads from the app's own files, with no network;
  - the assistant's read of the page is answered by local recognition, with no vision call;
  - the chips come out *found* and *unconfirmed*;
  - the highlight falls on the scanned words;
  - what was read reaches the cache.

  It passes with English and with Chinese + English.
- **Recognised pages are cached on disk** by four new commands. The cache holds one file per document, named from its content fingerprint (validated, never trusted as a path), and is pruned to 256 MB.

### Notes

- **The app carries about 10 MB more.** It ships the recognition engine, in builds with and without WebAssembly SIMD (macOS 12's WebKit has none), and the English and Simplified Chinese models. Nothing is downloaded at run time.
- **Other languages, handwriting and vertical Chinese are not recognised.** Such pages go to the vision model as before, if you have one.
- **Not measured here: recognition time on macOS and Windows.** Linux Chromium reads a page in 1–3 s. WKWebView and WebView2 are covered by the release builds and a manual check of one scanned document.
- **Still pending: a baseline with a real model** (`npm run eval:live`), which needs an API key.

## [13.1.0] - 2026-09-29

Every dependency at its newest version, and what the new versions can do put to use. Two of those upgrades would have broken things quietly, and were caught by measuring rather than by reading changelogs.

### Fixed

- **Scanned PDFs that use JPEG 2000 or JBIG2 images decode properly.** pdf.js ships the decoders for these as WebAssembly, alongside its colour profiles. PageWise never copied them or told pdf.js where they were, and scanned documents are exactly the files that use these formats. Both are now bundled and passed to pdf.js.
- **A model that stops responding now says so.** When a run hit the deadline in `agent-timeouts.ts`, it ended exactly as if you had pressed Stop — no message, no error. It now reports that the model stopped responding.
- **A provider error partway through an answer is readable.** OpenRouter and similar routes report a failure after the stream has begun as an error frame, which reached you as "[object Object]". It is now read like any other provider error, including the upstream provider's own explanation.
- **A step that fails partway is retried once** instead of ending the run. The retry keeps every page already read. Before, you retried the whole question and paid for every page again. If the failed step had already started its answer, its opening words may appear twice.
- **The usage popover's "cached" row appears.** The AI SDK reports prompt-cache reads under a field PageWise was not reading, so the row that shows the saving from keeping the system prompt stable had never appeared on any provider.
- **Saved conversations whose tool calls no longer match today's tools load cleanly.** Such a call is kept and shown, and the message it belongs to is no longer treated as empty.

### Changed

- **PDF extraction engine 1.17 → 1.25.2.**
  - **Citations:** on the evaluation corpus, 98.5% of verbatim quotes are found on their pages, up from 98.0%. One altered quote in 1,997 is wrongly accepted, down from two.
  - **OCR'd scans:** 1.25 treats scans with an OCR text layer as image-based and hands back no text for them. PageWise's region fallback recovers the text, which is now put back into paragraphs: broken words rejoined, line breaks removed, image placeholders dropped.
  - **Cropped pages:** 1.25 measures positions from the page's visible box (its CropBox), while pdf.js expects them from the page's full coordinate space. PageWise converts back to the full space. Without that step, on any page whose visible box does not start at the corner, highlights, links and citations would all be drawn shifted by the box's offset. Selections on such pages now read the region that was selected.
- **Everything else is at its latest version:** Tauri 2.12 with its plugins, AI SDK 7.0.122, pdf.js 6.3, React 19.3, Vite 8.3, zod 4.6, and vitest 5.
  - **Single-instance plugin:** on Windows, it now brings the existing window to the front.
  - **Settings store:** it no longer risks a deadlock when saving.

### Internal

- **The desktop crate is now built and tested locally**, not only in CI: `cargo test --locked`, 36 passed. A new golden fixture pins positions on a cropped page.
- **The evaluation re-extracts when the extractor changes**, not only when a document does.
- **`docs/reviews/2026-09-29-pagewise-v14-evaluation.md` evaluates the next major version:** every page checkable. Local OCR with word boxes would make citations on scanned pages checkable, highlightable and free of vision charges. A spike on the evaluation corpus found 80.2% of verbatim quotes among the OCR'd words: 98% on single-column prose and 85% on the Chinese contract.

### Notes

- **The `d<n>` document handle in citations is no longer reserved for anything.** 13.0 set it aside for citing across documents; multi-document work is not planned. A handle a model adds on its own is still accepted and ignored, so its citation is checked like any other.
- **The content security policy gains `'wasm-unsafe-eval'`**, which allows compiling WebAssembly and nothing else; JavaScript `eval` stays blocked.
- **Not verified here:** Tauri 2.12's behaviour on macOS and Windows. It is covered by the release builds and a manual check of opening a second file, saving settings and storing a key.

## [13.0.0] - 2026-09-29

The answer is the evidence. Since 10.0 a claim in the record could be checked against its page; the answer a reader actually reads could not. Its "page 12" was a link and nothing more. Now every fact the assistant takes from the document carries the words it rests on, PageWise looks those words up on the page it names, and the answer shows what it found.

### Added

- **Citations are checked, in every answer.** The assistant cites each fact from the document with the page and a short verbatim quote. Each citation is drawn as a small page number beside the sentence, in the colour of what the check found. The assistant's violet means the words are on that page. Red means the page has text and not these words, or the document has no such page. Muted means there was nothing to check: no quote, or a page with no text layer. The quote and the verdict are the chip's title. The check runs locally, costs nothing and needs no model call.
- **Clicking a citation lights the quoted words on the page.** It turns to the page and highlights the passage where it really is, not just the page it is on.
- **Each answer says how its citations fared.** *3 of 4 citations found on the page · 1 not found* appears under the answer, in red when something was not found.
- **The assistant is told which citations were not found.** On the next question it hears which of its last answer's quotes were not on their pages, and is asked to read the page before repeating them. Until now the one party that could not see a red citation was the one that wrote it.
- **Keep only what checked out.** Beside "Keep this" there is "Keep the verified sentences". Each sentence whose citation was found becomes its own record entry, with the confirming words as its evidence. It enters the record already *found on page N*, where a kept answer arrives as a claim still to be checked.
- **Search finds the page when the question is not in the document's words.** `search_in_document` was an exact substring match and nothing else, so "late payment penalty" found nothing in a contract that says "overdue amount". When the phrase is on no page, the pages are ranked by the query's terms. Those hits are marked as term matches, so the model can tell them from a phrase match. A phrase that is on a page returns exactly what it did before.

### Fixed

- **Quotes from two-column pages were found 40% of the time.** A page's text runs are listed top to bottom across the whole page, which interleaves the columns line by line. A sentence that wraps inside one column was therefore broken by the other column's lines. When the listed order fails, the matcher now follows the page's reading order. It moves to the next run on the same line, else the start of the line below in the same column, else the top of the next column. It never moves anywhere else, so it cannot reorder words.
- **A quote with straight quotation marks did not match the page's curly ones.** The same held for a ligature on the page against the letters typed for it, and for full-width against half-width punctuation. Quotation marks are now ignored on both sides, and both sides are NFKC-folded, before comparing.
- **Renaming a scanned document re-billed every page of it.** The vision cache was the one store 12.0 did not teach to follow a file by its content fingerprint, and the one whose loss costs money.

### Internal

- **`eval/`: the first thing in this repository that measures instead of asserts.** Every design note since 9.2 ended with "cannot be verified here". `npm run eval` runs three suites:
  - **The corpus.** Two typesetters, Chinese and English, two columns, tables, running headers and words hyphenated across lines, all from redistributable text. It also includes real third-party PDFs, fetched by hash and not committed.
  - **Where the ground truth comes from.** The app's own extractor produces it, via `eval/extract`, a Rust binary that includes `inspect.rs` by path.
  - **Citation location.** Quotes cut from exactly the text the model reads are located on their pages: **98.0% of 1,041**. On the generated corpus the rate was 78.5% before the reading-order fix and 99.4% after.
  - **False positives.** The same quotes, altered the way a careless or fabricating model would alter them, must be refused: **2 of 2,040** were wrongly found. One was a quote cut off mid-word, which is still a substring of the page. The other was on a UML diagram whose labels the extractor lists out of reading order.
  - **Search.** 36 questions are asked in the reader's words. The right page came first for **1 of 36 before, 27 after**, and was in the first three for **1 before, 32 after**.
- **`npm run eval:live`** asks a real model the evaluation's questions through the app as it ships. It drives the real UI in Chromium with the Tauri shell mocked from the extractor's output, and forwards the model requests to the provider named in the environment. `npm run eval` then scores the recordings offline. With no key it runs a scripted model, so the path can be checked without spending anything.
- **`npm run audit:citations`** follows one scripted answer through the stream, the Markdown plugin, the chips, the page highlight, the record and the next request. It found a freeze before release: a loop over a shared `/g` regex whose `lastIndex` a helper reset on every iteration.

### Notes

- **Not measured: how well any real model follows the citation format.** No model is reachable from where this was built. The format, the checks and the feedback are verified end to end with a scripted model. What a given model makes of them is what `eval:live` is for, and a model that ignores the format still answers as before, with no chips.
- **The system prompt changed**, so every reader's cached prompt prefix misses once, on the first question after upgrading. The tool definitions did not change.
- **Copied answers, the exported chat and the brief spell markers out as `[p. 12: “…”]`.** Outside the app, the quote is the only way back to the passage.
- **The citation format reserves a document handle, `〔d2 p12 "…"〕`.** It is parsed and ignored today. Citing across documents later will extend the format without changing it.
- **Term search is lexical, not semantic.** Nothing leaves the machine and nothing is a guess. The questions it still misses need a synonym it does not know: 保修 for 质保, or "hurts" for "defeats".

## [12.0.0] - 2026-09-05

One reading, one thing to take away. A reader opens a long document, asks, keeps what is worth keeping, comes back tomorrow to the page they were on, and leaves with a brief that stands on its own — every conclusion traceable to a page, every doubt named. Each of the four steps had a break in it; this release is the four repairs.

### Added

- **What you keep is kept whole.** "Keep this" used to store the first 500 characters of an answer and call that the record of it. A table became a row of pipes, the qualifying sentence at the end was gone, and nothing said so. The whole answer now travels with the entry — as Markdown, shown on request under its one-line claim — and the entry leads back to the answer it came from. A claim that had to be cut ends in an ellipsis now, so it never again reads as the whole of what was said.
- **One trust state per entry, read everywhere.** A finding carried four signals that never met: struck, replaced, written on an older version of the file, wording found or not found on the page. The panel read some, the model was told others. There is one now — *you checked this*, *wording found on page 12*, *nothing to check against*, *wording not found*, *page has no readable text*, *file changed — re-check*, *no longer stands* — and the panel, the note the assistant is given, and the exported brief all read it. What the reader sees flagged, the model is told to re-read before relying on. Where the reader can settle it, the line carries the one control that does: *I checked this*.
- **You can vouch for a claim, or rewrite it.** Editing the sentence, or confirming it as it stands, is the one trust state no lookup can grant — the page can confirm that the wording exists; only a person can confirm that the claim follows from it.
- **Export brief.** The record leaves PageWise as one Markdown file, filed by trust: conclusions, the evidence each rests on, and what still needs re-checking with the reason. Pages are named by their printed number with the sheet behind it. Nothing in it needs the chat to be understood.
- **The document reopens where you left it.** The page you were on, and the library row says so: *read to page 37 of 120 · 6 in the record · 2 to re-check*.
- **A renamed or moved file finds its own record.** Marks, findings and the chat were keyed on the path alone, so a rename made them vanish — "the record is gone", though nothing on disk had been touched. Every document now also carries a content fingerprint, and a record found under another path for a file with this content is re-keyed to where the file is now.

### Fixed

- **A scanned page is no longer accused of not carrying a citation it was never checked for.** A page with no text layer, or one whose text failed to load, was an empty list to the quote matcher, and an empty list made every quote "not on the page it cites". That sentence — the most important one in the product — was wrong for every scanned page. Such pages now say *page has no readable text — look at the page itself*, and the model is told the citation is unverified rather than false.
- **A word hyphenated across a line break now matches.** Recorded as a known limit at 10.0; hyphens and dashes are dropped from both sides now, so "reve-\nnue" is "revenue".
- **The assistant can no longer record a claim on a page the document does not have.** `note_finding` on page 999 of a three-page file returned `recorded: true`. Both writing tools now refuse a page past the end and name the real range; a historical entry that cites one is shown as *no longer stands* and never told to the model.
- **"第 {step} 步".** Eleven strings in each language were written with single braces and reached the screen verbatim, the running assistant's step counter among them. A test now walks both catalogs and fails on the next one.

### Internal

- **A store's version number can change without destroying what is in it.** Both per-document stores returned `[]` on any version they did not recognise — which made bumping the number the one change guaranteed to empty every reader's record. `store-migrate.ts` is the missing half: older blobs are migrated step by step, a blob from a later PageWise is kept aside rather than overwritten, and both stores went 1 → 2 in this release as the proof. The 9.0 decision to open a second file rather than touch `marks.json` was correct at the time and is no longer necessary.
- Placements are remembered per finding after the panel resolves them, so the record note built at send time reads what the panel already worked out without an IPC call of its own.

### Notes

- Confirming an entry settles it for the version of the file it was written on. When the file changes after that, the entry is *re-check* again until the reader confirms it on the new version or the assistant restates it.
- The fingerprint hashes the head, tail and length of the file, not the whole of it; two of a reader's own documents agreeing on all three is not a case worth a full read on every open.
- Not in this release, deliberately: automatic OCR of an unreadable page (it would send the page image to a vision model without being asked), scroll position within a page, and cross-document anything. See `docs/reviews/2026-09-05-pagewise-v12.0-design.md`.

## [11.0.0] - 2026-08-27

### Changed

- **"This one is selected" now looks the same everywhere it happens.** It had been written out in 29 places in six different ways — a filled pill here, a faint wash there, an accent border, a coloured label with no fill. The settings screen managed three of them in a single row of controls. There are two now, and each says something different: a bar down the leading edge of a row means *you are here*, and a filled control means *this is on*.
- **Every control shows keyboard focus.** Roughly three quarters of them had no focus style at all, and four switched the browser's own off. Tabbing through PageWise no longer means guessing where you are.
- **Answers are set at a reading size.** The assistant's replies, the claims in the record and the wording quoted under them were all at the size of a toolbar label. They now have their own scale, their own line spacing, and a line length that stops growing when you widen the panel.
- **The page looks like a sheet of paper.** It sits on a lifted canvas rather than on near-black, with an edge and a shadow of its own. A white page against pure black is a contrast the eye has to fight all the way down a long document.
- **Opening settings no longer looks like the document broke.** The dim behind a drawer was heavy enough to flatten a white page to muddy grey; it is lighter now, with a slight blur, which reads as *behind something* instead of *failed to load*.
- **An empty conversation starts where the conversation will.** The invitation to ask sat marooned in the middle of the panel with a few hundred pixels of nothing under it. It now sits against the composer, and the suggestions under it read down the panel as a short list instead of wrapping into a ragged four-line block.
- **Thumbnails fill the column they are in.** Each page was drawn at 96px inside a 146px card, with a band of background painted either side of every one. The sidebar was widened for the tab strip above it and the thumbnails were never revisited.

### Fixed

- **Two tabs in the page sidebar could both look selected.** With Marks open, Pages was marked selected as well — visibly, and to a screen reader. It went unnoticed while the selected state was a faint wash.
- Explanations in settings ran the full width of the panel; they now stop at a readable line length.
- The command palette's search field no longer draws a stray blue line under itself, and the first-run tip in its footer no longer looks like a link.

### Internal

- Selection is declared in exactly one stylesheet, and a test fails on the commit that styles it anywhere else. The same check now covers every stylesheet rather than only the numbered parts — which is how a second, differently-styled copy of one menu row had survived.

## [10.0.0] - 2026-08-26

### Added

- **The assistant's citations are shown on the page, and a citation that is not there is now caught.** When it records something it worked out, it quotes the wording the claim rests on — and PageWise looks that wording up in the page's own text. Found, it is underlined where it really is, with a mark in the margin beside it. Not found, the record says so: *this wording is not on the page it cites*. Nothing is taken on trust and nothing extra is paid for; the page either carries the words or it does not.
- **What the assistant established can be corrected across sessions.** Its record already survived closing the document, and the note it was given on later questions listed the claims and then asked it to correct any that were wrong — without naming a single one. It now names them, so a claim worked out last week can be revised this week instead of standing until someone notices.

### Changed

- **The record shows the wording each claim rests on.** It was always stored and never displayed, which meant the one thing that makes a claim checkable was the one thing you could not see.
- Findings are drawn in their own colour — not your highlighter's yellow, not the teal of a note somebody else left in the file. Three authors can write on a page and it should never be a guess which one did.

### Notes

- A quote is matched ignoring line breaks and spacing, so a sentence that wraps across two lines still resolves — in English and in Chinese alike. A word hyphenated across a break does not, and is reported as unlocated rather than placed somewhere it might not belong.
- Very short quotes are neither confirmed nor doubted. A handful of characters occurs on almost any page, and a false warning about a citation is worse than none.
- Claims you struck out, and ones the assistant later replaced, stay in the record and stop being drawn on the page.

### Internal

- Six CSS selectors were declared in two stylesheet parts at once, the later silently winning — a button border, a list's numbering, a panel's positioning, all written twice and half-dead. They are merged, and a test now fails on the commit that introduces the next one.

## [9.6.0] - 2026-08-26

### Added

- **Opening a second PDF uses the window you already have.** Double-clicking a file, or opening one from the terminal, started a second copy of PageWise with its own empty conversation and its own idea of which document was open. It now hands the file to the window that is already running and brings it to the front.
- **PDF files can be opened with PageWise from the desktop.** It registers as a PDF viewer, so double-clicking one is an option your system offers.
- **The window remembers how you left it.** Size and position survive a restart instead of resetting to 1200×800 wherever the system decides to put it.

## [9.5.0] - 2026-08-26

### Added

- **PageWise can see the notes already written on a document.** A PDF that reached you through other people carries their highlights, their sticky notes, their questions in the margin — and until now none of it existed as far as PageWise was concerned. They are drawn on the page, deliberately unlike your own marks so the two can never be confused, and the assistant can read them: someone has already said which sentence matters and why, and an answer given without that is an answer given with less than you have.

### Notes

- A highlight carries the sentence it covers, so a note reads as "on *this*, they said *that*" rather than as a coloured rectangle.
- Marks with nothing written on them and nothing underneath are left out — a coloured box means something only to whoever drew it.
- Nothing here is editable. A note in the file is somebody else's; your own marks stay yours.

## [9.4.0] - 2026-08-26

### Added

- **PageWise now reads the number printed on the page.** A book numbers its front matter i, ii, iii and restarts at 1 for the body, so the page whose footer says "47" is the 59th sheet — and until now every number you said meant something different to the app than it did to you. Where the two differ, the toolbar shows the printed number first and the sheet count behind it, the page box accepts what is printed (type `1` and land on the body's first page, or `iv`, or `A-3`), and the assistant can be asked for a page by the number you read off it. Documents numbered the obvious way are unchanged in every respect.

- **Section lists now come from the document when it has one.** A well-made PDF tags its own headings, and PageWise was ignoring that and guessing from font sizes instead. Where a document declares its structure, the sidebar and the assistant use what it declares. Bookmarks still win when there are any; the guess is still there for the documents that say nothing.

### Fixed

- **The section names you saw and the ones the assistant used could be different lists.** On a PDF with bookmarks, the sidebar showed headings recovered from the text while the assistant answered against the bookmarks — so asking about a section by the name in front of you could come back as "no such section". Both now read one list, resolved once when the document opens.

### Notes

- The page-label mapping is deliberately not sent to the assistant. Three hundred pages is three hundred labels, and that would cost more on every question than the pages the question is about — so the assistant is told one sentence and hands the printed number back for exact resolution here.
- A number printed on more than one page — a document that restarts its numbering per chapter — resolves to nothing rather than to a guess, and the sheet position stands.

## [9.3.0] - 2026-08-26

### Changed

- **The PDF engine is a major version newer.** The library PageWise uses to read PDFs — text, tables, and the judgement of whether a page is a scan — had been held on a pre-1.0 release while its authors published 1.0 and sixteen versions after it. It now tracks the current one. On all six reference documents the reading is identical to the character: same text, same tables found, same pages judged to need scanning. Nothing you read should change; the point is that the next improvement upstream can now arrive.
- **Every other dependency moved to its newest version too**, on both sides of the app.

### Fixed

- **The weekly check for changes in that engine had been reporting all-clear while looking at nothing.** It asked for updates within a range that stopped below 1.0, so it never saw the versions it existed to warn about. It now compares against what is actually published.

### Notes

- Console output is stripped from release builds by a different mechanism than before — the build tool dropped the one it used to use. The check that asserts nothing reaches your devtools is what caught it, and it caught five calls that had started slipping through.

## [9.2.4] - 2026-08-21

### Fixed

- **A search highlight came back long after the search was over.** Jump to a hit, read on, and hours later scroll back past that page: the phrase was still marked, with no search running and nothing on screen to say why. It was never forgotten — only hidden, because the mark draws on its own page and you were somewhere else. It is now forgotten as soon as you leave the page you jumped to, which is what the code had claimed to do all along.

## [9.2.3] - 2026-08-21

### Fixed

- **Every mark you made was drawn upside-down on the page.** Not the text of it, and not its size — its position. A box drawn across the top of a page appeared across the bottom, mirrored about the middle. Measured on a Letter page: a mark dragged from 5% to 15% down was drawn at 85%, and one dragged at 80% to 92% was drawn at 8%. Its width, its height and its horizontal position were all exactly right, which is why this looked like a rendering quirk rather than what it was — and a mark drawn symmetrically about the middle of the page landed correctly, so it is invisible in exactly the case anyone would check first.

### Notes

- The cause: a mark is stored measured from the page's top edge, because that is what reading the text under it requires. Links and search hits come from the document measured from the bottom, which is how PDF itself counts. Marks were being drawn through the second, and the two differ by a flip. Marks already saved are not touched and now come back in the right place — nothing needs re-making.

## [9.2.2] - 2026-08-21

### Fixed

- **A page shorter than the screen was nowhere you could be.** PageWise decided which page you were on by which one covered the most of the window. A half-height page — a chapter divider, a plate, the short page at the end of a section — is covered by more of its neighbour at every scroll position there is, so it could never win: the page number counted 1 2 3 4 5 7 8 9 10 straight past it, the thumbnail highlight skipped with it, and asking "这一页讲什么" while that page sat alone and complete in the middle of the screen told the assistant you were looking at the next one. Measured on a ten-page document with one half-height page: the toolbar said 7, the hint sent to the model said page 7, and page 6 was the only page fully visible.
- **Navigating to a page and reading the page number back could disagree.** The same cause: jumping to a short page put it at the top of the window, where its taller neighbour still covered more, so the two halves of the app answered differently about where you were and a single scroll flipped the number without you having moved.
- **Scrolling back through a stretch you had jumped over threw your place away.** Pages are measured as you reach them, so after jumping to page 50 the forty pages behind it are still standing in at page 1's height. Scrolling back up measured each one for the first time and moved everything below it — including the line being read. Measured on a sixty-page document with mixed page heights: one scroll up moved the text by nothing at all, and a later one lost 488 pixels of it, most of a screen, mid-sentence.

### Notes

- The rule for which page you are on is now three, in order: at the end of the column, the last page; otherwise a page you can see the whole of, whatever share of the screen its taller neighbours take; otherwise the page covering the most of the window. Together these make navigating to a page and reading the page number back agree at every page height — an invariant that was already written as a test and only ever run on pages that were all the same height, the one shape where it cannot fail.

## [9.2.1] - 2026-08-18

### Fixed

- **The assistant was writing its answers at its lowest thinking setting.** Reading a page needs no deliberation, so PageWise turns thinking down for those steps and back up for the step that puts the answer together. It never turned it back up: the restore was keyed to the step limit — twenty steps — and a run ends when the assistant decides it has read enough, usually after three or four. So the cheap setting covered the whole run including the answer, and the full setting was spent only when a run was being cut off at the limit, which is the least useful moment there is. Measured on a real request: a four-step run sent the lowest setting four times while the run was configured for the middle one.

### Notes

- Which step writes the answer cannot be known in advance — the decision is the assistant's, and the setting has to be chosen before the step runs. So the rule is now the other way round: only steps with nothing read yet are treated as mechanical, and every step after the first page is read gets the full setting, because any of them might be the one that answers.
- **This costs more than it saves on long runs.** A twenty-step run now spends nineteen steps at the full setting instead of one. That was chosen deliberately: the answer is the thing you actually receive, and how much a cheap setting costs it cannot be measured without a live model — so the choice went to the answer rather than to a number nobody can check.
- Thinking stays off entirely when you have it switched off, or when the model does not support it. This changes nothing in that case.

## [9.2.0] - 2026-08-18

### Changed

- **What the assistant has worked out now lives beside the conversation, not in the page sidebar.** The assistant panel has two tabs: Chat, and Record. The record was put in the 160-pixel page thumbnails column in 9.0, which is sized for a picture of a page — a claim there wrapped to as many as ten lines. Measured on the same entries, the widest goes from ten lines to three, and six entries take ten lines instead of twenty-nine.
- **The page sidebar is about the page again.** Pages, Outline and Marks — what you put on the document stays where you put it.

### Added

- **Keep an answer.** Every finished answer has a "Keep this" button. It writes what the assistant said into the record, anchored to the pages that answer actually read, marked as yours rather than as the assistant's. The next question then carries it, the same as anything the assistant recorded itself.
- **See only what bears on the page you are reading.** A toggle above the record filters it to the current page.

### Notes

- Your entries and the assistant's are never the same colour and each says whose it is in words — what came off the page and what was worked out about it have to stay tellable apart, and colour alone does not survive a colour-blind reader.
- Keeping an answer invents nothing: the pages it records are the pages that answer read, which the app already worked out and already showed you under it.
- A long answer is shortened to whole sentences, and if not even one sentence fits, to whole words with an ellipsis. The full answer stays in the transcript.
- **The 9.0 design promised findings drawn in the margin beside the text, and that has been dropped rather than postponed.** A finding is anchored to page numbers, not to a rectangle — the assistant reads page text and has no coordinates at all, so there is no place on the page to draw it. Filtering the record to the current page is the honest version of the same idea.
- The acceptance target written for this release — claims wrapping no more than twice — was mis-specified and is not met for the longest ones: a claim may be up to 500 characters, so no fixed line count can hold for all of them. The real measurement is the comparison above, on identical text.

## [9.1.0] - 2026-08-16

### Fixed

- **Everything PageWise told the assistant about your current situation was being thrown away.** Which document is open, how many pages it has, which page you are looking at, and the instructions for a whole-document question — all of it was assembled correctly on every question and then discarded before the request was sent, because it was attached to a field the assistant framework no longer uses. It has been silently doing this for as long as the code has existed. Asking about "this page" was working by luck, from the wording of your question alone.

### Added

- **What was established earlier now comes into the next question.** The findings the assistant recorded in 9.0 are sent with your next question, so it does not have to read the same pages again to work out what it already knew. Claims you struck out, and ones the assistant itself corrected, are never sent.

### Notes

- The record is capped at about 2,000 characters per question — roughly a third of what reading one page costs, which is the trade this exists to make. When there is more, the most recent entries are kept and the question says how many were left out.
- It is attached to your question rather than to the assistant's standing instructions, deliberately. The instructions are what providers cache first, and a record that grew each turn would throw that cache away on every question — turning the saving into a permanent loss.
- The record does not stop the assistant reading. It says what is already known and asks it not to re-read pages purely to re-derive that; the pages are still one step away when a question actually needs the text.
- The discarded-context bug was found by dumping the request the provider actually receives. The function that builds the hint had eight passing tests and all of them were right — it was the name of the field the result was assigned to that was wrong, one layer above where those tests stop. That field name is now pinned by a test of its own.

## [9.0.0] - 2026-08-16

### Added

- **The assistant can write down what it worked out.** Until now all six of its tools only read, so every question started from nothing: it would read page 12, answer, and read page 12 again from scratch six questions later. It can now record a finding — a claim, and the pages it came from — and correct one when later reading contradicts it. The old wording is kept beside the correction, with the reason.
- **One record for the document, written by both of you.** Your marks and the assistant's findings now appear in a single list under the same tab, in page order. They are never the same colour and each finding says whose it is in words: what came off the page and what was worked out about it must stay tellable apart.
- **Every finding shows the pages it came from, and you can strike one out.** A struck finding stays on screen so you can undo it, and is never told to the assistant again. A claim with no pages is refused outright rather than stored.

### Notes

- This is the first half of a change described in `docs/reviews/2026-08-15-pagewise-v9.0-design.md`. The record is written and shown here; **9.1** is where it starts replacing re-read pages in what the assistant is sent, which is where the saving is.
- **It costs something now and saves later.** Two new tools add about 203 tokens to the description block sent with every question — a byte-proportional estimate against the 736 previously measured, not a token count, because there is no way to measure tokens properly here. That cost is paid on every question from today; the saving arrives in 9.1 and only for documents whose pages get revisited. Both tool descriptions are deliberately the shortest in the set for this reason.
- The findings live in their own file rather than joining `marks.json`. Adding them there would have meant changing that file's version, and the mark loader discards data whose version it does not recognise — every existing reader's marks would have been thrown away on first launch.
- A finding is anchored to page numbers, not to a rectangle like a mark. The assistant reads page text and has no coordinates; pinning a claim to a rectangle it never chose would be an invented anchor, which is worse than a coarse honest one.
- Findings written before the file changed are kept and flagged rather than discarded, exactly as marks are.

## [8.1.8] - 2026-08-15

### Fixed

- **Page references in answers were not clickable, and never had been.** When the assistant wrote "see page 2", that was meant to be a link that jumps the preview to page 2. It was being rendered as plain text instead: the markdown renderer's link sanitiser does not recognise PageWise's own internal link scheme and blanked it out, so every citation in every answer lost its destination on the way to the screen. They work now.
- **The document outline was flat below the second heading level.** Sub-sections indented once and then stopped, so a sub-sub-section sat at exactly the same place as a chapter title and the outline showed nothing about how the document nests — which is the one thing an outline is for. Each level now steps in, up to five deep, after which the indent would cost more in title than it gives back in structure.

### Notes

- Nothing failed loudly in either case. The page-reference machinery has its own tests and they all passed: they check the step that finds the reference, which was always correct, and the loss happened one layer below them. It took opening a real conversation and counting the links on screen — zero, where there should have been sixteen.
- The outline's indentation was a single style rule covering level 2 and nothing beyond it. It has been replaced by one that follows the level itself, so a document nested deeper than its author expected still reads correctly.
- Also looked at and found sound: the marks list with real marks in it, at both window sizes; and a four-turn conversation with tool steps, streamed prose and the pages-read trail.

## [8.1.7] - 2026-08-15

### Fixed

- **A wide assistant panel could push two of the toolbar's buttons off the document and under the panel itself.** The panel can be dragged between 360 and 480 pixels, and that ceiling took no account of the window it was in. In the smallest window PageWise allows, a 480-pixel panel leaves the toolbar 199 pixels for 302 pixels of controls, so "Mark a region" and the zoom control were drawn past its edge, behind the assistant's own header, where neither could be clicked. How wide the panel may be now depends on the window, and it is re-checked when the window is resized.

### Notes

- This is not only a drag away. The panel's width is remembered, so sizing it on a large display and later opening a small window brought the same layout back — that restore is the case the limit mostly exists for.
- The limit only applies where it must: from a 1100-pixel window upward the full 480 is still available, unchanged. Checked at 900, 1000, 1100, 1200 and 1440 with the page thumbnails open, which is the tightest the document side ever gets.
- The panel now also reports the width it will actually accept to screen readers, rather than always claiming 480.

## [8.1.6] - 2026-08-15

### Fixed

- **In a small window, the buttons above the page drew on top of each other.** The page number and its arrows are centred in that bar, and they were centred by being lifted out of the layout — so the bar arranged the filename and the tool buttons as though they were not there. At a wide window nothing showed. At the smallest window PageWise allows, the middle group covered both neighbours, and clicking "Mark a region" or the thumbnails button pressed a page arrow instead. Neither could be reached at all.
- **The third tab above the page thumbnails was still being cut off.** 8.1.4 and 8.1.5 shipped with it: widening the sidebar in 8.1.3 gave the room to the sidebar, but the tab strip shares its row with another control and never received it. The strip had 119 pixels for 124 of tabs, at every window size — which is why making the window bigger never showed it either.
- **The filename no longer shows as a single stray letter.** At the narrowest window with the page thumbnails open there is no room for it, and what was drawn was the first character of the name — which reads as a fault rather than as truncation. It is now left out, and only in that one case.

### Changed

- **The page sidebar no longer has its own close arrow.** The button beside the toolbar's page-number controls already opens and closes that panel, is present whenever the panel can exist, and is the only one of the two that can bring it back. Removing the duplicate is what gave the tab strip its room; widening the sidebar instead was measured and would have pushed the toolbar back into the overlap fixed above.

### Notes

- All three were found at 900×600 — the smallest window this app permits, and a size nothing had ever been looked at in. Every screenshot before this release was taken at 1440×900.
- The first repair for the toolbar was wrong in an instructive way: it centred the middle group correctly and squeezed the right-hand column to 78 pixels for 168 pixels of buttons, which pushed the same two buttons out the other side. Same defect, one layer deeper.
- 8.1.3's check has been corrected rather than removed. It asserted a width on the sidebar, and passed for two releases while the tab it was written for was still cut off — a proxy for the thing that matters is not the thing that matters.

## [8.1.5] - 2026-08-15

### Fixed

- **A document that would not open said so twice, and the second copy blocked the first.** The failure was reported both as a banner across the top of the window and as a toast in the same corner, four pixels apart — and the toast's close button landed exactly on the banner's Dismiss, so the banner could not be closed until the toast expired on its own. The banner stays; a document that would not open is a state you are left in, not an event that went past.
- **Every row in the Library repeated the filename it had just printed.** The second line showed when the file was opened and where it came from, but "where it came from" ended with the file's own name — so an ordinary paper wrapped onto two lines and a long export onto three, and none of that height carried anything new. The line now says the folder.
- **The AI Provider panel could report a bad key and call the connection verified at the same time.** A green "In use · verified" badge sat directly above a red "Invalid API key" banner. The badge now says "Connection failed" while that error is on screen.

### Notes

- All three were found by photographing the app rather than reading it — the error screens and the Library drawer were the last surfaces the screenshot harness had never opened. Each is held by a test in the normal suite, and each of those tests was checked to fail when its fix is reverted.
- The connection panel's failure is still reported twice, once in the panel and once as a toast, and that is deliberate: its banner sits inside a scrolling panel, so a reader who scrolled down to reach the Test connection button could otherwise get no answer at all. The load failure's banner is fixed to the window and has no such problem.
- A failed connection test does not un-verify the provider. That flag gates the assistant, and a single dropped request should not lock a reader out of chat.

## [8.1.4] - 2026-08-15

### Fixed

- **Page numbers under the thumbnails were covered by the thumbnail below them.** Only the last page's number was ever visible. They were all there, in the right colour — each one was simply drawn past the bottom of its own row, where the next row starts.
- **The thumbnails are bigger.** The row they sit in was too short for a portrait page, which is what caused the numbers to spill; sizing it properly gives the page itself more room, which is the whole point of a thumbnail.
- **Scrolling a long document's thumbnails no longer drifts.** The list only draws the rows near the window and works out where they go by measuring one row — but it measured the button without the space beneath it, so the arithmetic was eight pixels short per row and further out the further you scrolled.

### Notes

- A page wider than portrait now shrinks to fit its row rather than making every row taller, keeping its proportions as it does. A row height that changes with the page and a list that measures every row the same cannot both be right, and the list's arithmetic depends on the measurement.
- The first fix tried here made the numbers visible by shrinking the page instead — correct by every number, and visibly worse: the thumbnail became a sliver. It was thrown away rather than shipped. Screenshots are the only reason that was noticed.

## [8.1.3] - 2026-08-15

### Fixed

- **The third tab above the page thumbnails was cut off mid-word.** "Pages", "Outline" and "Marks" needed more room than the sidebar gave them, so "Marks" ran past the edge and read as "Mar". The sidebar is a little wider now.

### Notes

- Narrowing the tabs instead recovered only part of the gap, and their type is already at the bottom of the scale — which is a floor in a tool meant for reading, not a size to go below. Letting the strip wrap onto a second line would have looked like a mistake. So the sidebar got the width; the thumbnails in it are unaffected.
- The width is set above the point where the labels merely fit. The measurement comes from the screenshot harness, which runs a different browser engine from the ones the app ships in, and type is exactly the thing that differs between them.

## [8.1.2] - 2026-08-15

### Changed

- **The screenshot script can now reach the page/outline/marks sidebar.** It could not before, for a reason that took a while to see: that sidebar is deliberately hidden for a document with only one page, and the only sample file the script had was one page long. So the control genuinely did not exist to open, and its absence looked for a moment like a missing button. A three-page sample file was written for the purpose.

### Notes

- With the sidebar finally on screen, its tab strip turns out to be wider than the sidebar itself — "Marks", the third tab, runs 49 pixels past the edge and is cut off mid-word. Measured, not eyeballed. It is not fixed here; this release is the part that makes it visible, and the fix wants a round with room to check it.

## [8.1.1] - 2026-08-15

### Changed

- **The screenshot script now also photographs in-document search**, the surface whose results were being drawn off the bottom of the window until the previous release. A check that never opens the screen it was written for is a check in name only.

### Notes

- An automatic detector for that whole class of fault — content that exists, is styled correctly, and is drawn where nobody can see it — was written this round and **not shipped**. It failed to catch the bug it was written for, three times, for three different reasons; the last version could scroll an unrelated pane until the lost content came into view and then called it reachable. A check that reports "all clean" is worth nothing until it has been shown to fail on a real instance, and this one never did.

## [8.1.0] - 2026-08-15

### Fixed

- **Searching inside a document showed you nothing.** It found the matches — the count, the page numbers, the surrounding text were all built correctly — and then drew them just past the bottom edge of the window, where you could not see them. The panel had also grown to the full height of the window, so the frosted surface it sits on covered the document you were searching.
- **The close button in that panel sat on a line of its own**, a bare ✕ under the search box, instead of beside it.

### Notes

- One default did all of that: the panel is laid out as a flex item and nothing said how tall it should be, so it took the whole window. The results are positioned relative to it, which put them 858 pixels below the top of the screen.
- Nothing was broken enough to fail a test. Every element existed, with the right text and normal contrast — the only thing wrong was where it landed, which is why this survived until the app could be photographed. The second one was invisible even then, until the first was fixed.

## [8.0.4] - 2026-08-15

### Changed

- **The library that stores your API key in the system keychain, 3 → 4.** Where the key lives and how it is read are unchanged: macOS Keychain, Windows Credential Manager, Secret Service on Linux.

### Notes

- Version 4 is a different library wearing the same name; what is used here is its compatibility layer, which keeps the previous interface exactly. Its authors suggest applications eventually move to the new one directly, which is a larger change and not this one.
- On Linux the underlying Secret Service client changed. It talks to the same keychain, and these calls already run off the main thread, so nothing about the app's behaviour depends on which one it is.
- On a machine with no keychain at all, the message the library produces changed wording. Nothing in the app reads that text — a keychain failure of any kind already falls back to the local store — but a test did, and it had to be taught the new phrasing.

## [8.0.3] - 2026-08-15

### Added

- **A check that no debugging output reaches the shipped app.** It runs after every build. Console messages were already being removed, but only because a setting said so, and settings stop being true quietly — this one had, in a way nobody would have noticed until it was in someone's browser console.

### Changed

- **Vite 7 → 8, and the React plugin 4 → 6.** Building the app went from about eight seconds to under two — roughly four times faster, measured three runs each way. What ships is the same code; only the tools that assemble it changed.

### Notes

- These were meant to be two separate releases, one upgrade each, so that anything that broke could be blamed on one thing. They could not be separated: the older React plugin refuses to install alongside the newer Vite, so the halfway state does not exist. The rule gave way to the fact.
- The new bundler accepts only one of the two ways of describing how the app is split into files, so that description was rewritten in the other form. Checked rather than assumed: the same pieces, total within three kilobytes of before.

## [8.0.2] - 2026-08-15

### Changed

- **TypeScript 5.8 → 7.** Checking the whole codebase for type errors went from about 6.9 seconds to about 1.6 — a little over four times faster, measured three runs each way on the same machine. Nothing in the app changed and nothing needed changing: the new compiler reported zero errors on the existing source, first try.

### Notes

- The compiler only checks types here; the bundler does the actual translation and never consults it (`noEmit` is set). So a compiler change cannot alter what ships, which is why this is a patch release despite being a major version of the toolchain.

## [8.0.1] - 2026-08-14

### Changed

- **The screenshot harness now covers the screen you actually spend time in** — a question, the assistant reading a page, the answer streaming in, the pages-read footer. The provider is faked at the network edge rather than inside the app, so the tool loop, the streaming text and the citation rendering are all the real code. Nothing about the app changed; this is what makes the next round of interface work possible to check.
- The harness's fake document now matches the file it opens. It claimed three pages for a one-page fixture, which made the preview report "Invalid page request" — the app telling the truth about a lie it had been told, and the second time the harness invented a defect that was not there.

### Notes

- Looking at the answering screen this way turned up nothing to fix. Two things that looked wrong were the harness's own fault, and a third — the faint action icons under each answer — is deliberate: they sit at half strength and come up to full on hover. Recorded because a round that finds nothing is worth the same as one that finds something, provided it actually looked.

## [8.0.0] - 2026-08-12

### Added

- **The app can be looked at.** Until now every review of how PageWise looks was done by reading its code — the one that tried to open it in a browser got a blank page and said so in its first paragraph. That is why "the interface is rough" kept being raised and never resolved: nobody could see it. `npm run ui:shots` now opens the real app in a browser against a faked desktop shell and photographs the screens you actually use. It touches no application code and ships nothing.

### Fixed

- **The welcome screen said the product's name twice**, one line under the other, in both languages — the title already contains it. Visible in a screenshot in a second; invisible in the code, which is where everyone had been looking.
- **Two buttons for one action.** With a document open and no AI configured, the top of the chat panel offered a "Configure in Settings" link while the bottom offered a "Configure AI" button. The explanation stays; the duplicate control is gone. Where there is no document — and so no button at the bottom — the link remains, because there it is the only way through.
- **Links stopped looking like unstyled web pages.** The inline links on the welcome and empty screens were permanently underlined, which on a dark interface reads as a page nobody styled. They underline on hover and on keyboard focus now.

### Changed

- **Depth and motion are on a scale, like spacing and type already were.** Twelve drop shadows had been written out by hand across eleven different values, while the one shadow that had a name was used once in the whole app; two animations had been given two different speeds each, so the same kind of popover opened at two rates depending on which one you opened. Both are now three steps, both follow the light and dark themes on their own — which deleted three rules that existed only to restate a shadow for the light theme — and a new value off the scale fails the build unless it says why.

### Notes

- The browser the harness uses is not the one the app ships in, so it settles layout, wording, empty space and duplication — not pixels, colour or font metrics. Every defect above is in the first category. It is also not a screenshot-comparison gate: pixel baselines across machines are flaky enough to get waved through, and a check that gets waved through is worse than none. What holds these fixes is ordinary tests asserting what is on screen.
- The first thing the new depth-and-motion check did was find two animations the search that motivated it had missed, because their names had capital letters in them.

## [7.8.0] - 2026-08-11

### Fixed

- **A model that stopped answering used to leave the app waiting forever.** If a provider accepted the connection and then went quiet — a dropped socket, a wrong base URL, a proxy that never replies — the answer stayed mid-stream with no end and no error. Nothing told you it had died, because from the outside a hung connection and a model thinking hard look the same. There are now deadlines: ninety seconds to start answering, forty-five between one piece of the answer and the next, and thirty seconds for the two "Test connection" buttons in Settings, which previously could spin until you gave up on them.

### Changed

- **The tool descriptions that make up the cached part of every request are now held in place by a test.** They are the first thing sent and the first thing a provider caches, so editing a word of one — a normal, harmless-looking change — quietly costs everyone with a warm cache a full re-read of it on their next question. Nothing said so anywhere. A change to any of the six now fails the build and says what moved, so it becomes a decision rather than an accident.
- Kept current with the SDK and the PDF library: `ai`, the React and OpenAI adapters, the icon set, and the Rust side including the PDF parser.

### Notes

- The deadlines above are set to catch a connection that is dead, not one that is slow, because firing early is the worse mistake: it kills a run that was working and you pay for the whole context again on the retry. The first draft had a ceiling on a whole run that was lower than the longest run the app itself permits — a test comparing the two numbers is what caught it, not the arithmetic that produced them.
- Two of the vision paths already had deadlines and did not need these. It was the paths nobody had thought about that had none, which is the usual shape of this.

## [7.7.0] - 2026-08-09

### Fixed

- **A document's "send the page screenshot" and "use web search" choices could outlive the document.** They are remembered so that retrying a question re-runs it the same way, and they were cleared on the one path that closes a document — which held only because every caller remembered to call it. Any other route to a new conversation carried the previous document's choices into it. Clearing is now part of the conversation changing, not of the caller being careful.

### Changed

- **The parts of the app that hold every message, and every API key, now have tests.** The hook every question passes through — send, edit, retry, mid-run correction, the optimistic message and its removal on failure — had none, and neither did the settings panel. Between them that is 1,400 lines of the app's most stateful code. Fourteen tests now hold the hook's promises and six hold the settings panel's, and each was checked by breaking the thing it guards and confirming it fails.
- **Every hand-written `<button>` in the app now says why it is not the shared one.** A release two versions ago replaced twenty-one button styles with a single component and argued that a handful of elements should stay as they were — a card is not a control, a tab is not a button, a link inside a sentence has no box around it. That argument was right and was written down once, about a set nobody listed, so nothing could tell an argued exception from something no one had got to. All 33 are now labelled with the reason, and a new one without a reason fails the build.
- The key-fingerprinting used to notice when you change an API key is now tested directly, including that neither the fingerprint nor the snapshot it goes into ever contains the key.

### Notes

- The evaluation for this release said the settings layer was thinly tested, counting it as one 2,000-line block. Its logic half was not: `settings.ts` had 38 tests covering migration, keychain fallback and the store's edges, and `llm.ts` had 12. The untested half was the interface, and the thinnest layer in the app was somewhere else entirely — the hooks. The same evaluation also listed a file that does not exist; the check behind it looked for a test and never asked whether there was anything to test.
- One thing 7.6 shipped is still unverified against a real provider: a correction typed mid-answer is delivered as a message appended after the last tool result, and that shape has only ever been checked in unit tests. Interrupting an answer once will settle it — the fallback to the old behaviour is already there if a provider objects.

## [7.6.0] - 2026-08-08

### Added

- **A correction typed while the agent is working now reaches the run that is working.** Sending mid-run already redirected the answer, but it did so by stopping the run and starting another — and every page the first run had read went back into a fresh context and was billed again. The note is now handed to the loop as a message its next step reads, so nothing is stopped and nothing is re-read. It also lands on the question you asked, so the transcript records what you said and why the answer changed; a correction that arrives after the run has finished comes back to the composer instead of disappearing.

### Changed

- **The 3,590-line stylesheet is now thirteen numbered parts.** It had two section comments in it, and rules near the end existed only to override rules a thousand lines earlier, so which declaration applied was decided by source order. The parts are cut to preserve that order exactly — building before and after produces a byte-identical stylesheet — and a check fails if the order ever drifts, because moving a part changes what the app looks like.
- **116 rules and four animations with nothing behind them are gone**, left over from the v3 shell replacing the sidebar, the recent-files list and the onboarding steps. The stylesheet the app downloads is 17% smaller. The tool that finds them was wrong in both directions before this — it called a rule live because a source file happened to be *named* after it, and called pdf.js's own class dead — so the count it reported could not be trusted; it reads markup now.
- Unreachable rules, orphaned animations, a reordered cascade and a value a design token already names each fail the test suite now, rather than being tidied by hand every few releases and growing back.

### Fixed

- **The drop overlay and the loading overlay stayed near-black in light theme.** Both had the dark theme's background colour written out as a literal, so dropping a file or opening a document in light mode covered the window in a scrim that matched nothing on screen.
- **A highlight and its own border could disagree.** The highlighter yellow was written out four times with four different blend amounts; it is one colour with a name now.

### Notes

- The evaluation for this release reported "95 hardcoded sizes" in the stylesheet. The real number was **one**. The measurement counted `margin: 0`, `border-radius: 50%`, values already using tokens, and every text-relative size in the Markdown styles — so the conclusion drawn from it, that the type and spacing scale were only locally observed, was wrong. Coverage was already near complete. The corrected measurement is a script in the repository, and it documents why the old number was off by about ninety-five to one.
- Two items the evaluation listed as measurements were not done: both need a real model call against a real document, which this repository cannot make on its own. What *is* established is that nothing in the app has ever asked a provider to cache anything explicitly, so on any route that requires an explicit request, prompt caching is off rather than merely missing. Deciding whether that matters takes one long conversation and a glance at the usage panel.

## [7.5.6] - 2026-08-08

### Fixed

- **Asking about a page, with follow-agent on, did not go to that page.** Naming a page in your question switched following off entirely instead of narrowing it to the page you named — so "第5页讲了什么" had the assistant read page 5 while the preview stayed parked wherever it was. The guard exists so the preview does not wander to pages you did not ask about, and it still does that; it now lets through the one page it was most clearly meant to allow. A named range follows anywhere inside it. A question that is about the whole document still keeps the preview still.

## [7.5.5] - 2026-08-07

### Fixed

- **Long conversations got more expensive at the point they were supposed to get cheaper.** Past twelve exchanges, the older ones are folded into a single note so the conversation stops growing. That note goes at the very front of what is sent — inside the part every provider caches — and it named the number of folded exchanges and quoted them, so its text changed on every single turn from the thirteenth onwards. A changed first line means nothing after it can be read from the cache, so each question re-bought all twelve kept exchanges at full price, which is something the unwindowed conversation it replaced never did. The fold now moves in steps of four turns instead of one, so the front of the prompt stays identical between moves and one turn in four pays for the change rather than every turn.
- **The note that replaced the old exchanges grew as fast as they did.** It quoted every folded question, up to 60 characters each — several thousand characters a hundred turns in, in a line whose entire purpose is to be smaller than what it replaces. It now quotes the six most recent and counts the rest, so it stays about the same size whether it stands in for ten exchanges or two hundred.

## [7.5.4] - 2026-08-07

### Fixed

- **Re-indexing threw away paid-for pages it was never going to re-scan.** A re-index rescans a bounded window — 50 pages by default — precisely so the text it discards is text it will pay to replace. But alongside that it deleted the saved index for the *whole* document. The pages outside the window keep their text for the rest of the session, so nothing looks wrong; they simply have nothing left on disk, and get scanned and billed again the next time you open the file. On a 200-page scan you had already indexed, changing your vision model quietly discarded 150 pages of work you had paid for. Only the pages actually being re-scanned are forgotten now.
- **The re-index message named a number that was not true.** It always said "up to 50 pages", whatever the page-scanning budget was set to — and said it even when the budget was zero and nothing was being re-scanned at all. It now reports the real count, and says plainly when there is nothing to do.

## [7.5.3] - 2026-08-07

### Fixed

- **Looking at a figure painted the whole page at up to four times the pixels it meant to.** Rendering a crop hands pdf.js a scale, and pdf.js multiplies that scale by the display's pixel ratio — so a caller wanting a specific pixel count has to divide the ratio back out. Sending a *page* to the vision model has done that since 3.4.0. Sending a *figure*, written later, never did: on a retina display the crop came out at twice its intended long edge, and the 4096px ceiling that stops a small figure from demanding an enormous page render was quietly 8192px. That ceiling is the limit that binds most of the time — on a letter page any figure under about 300pt is capped by it — so the usual outcome was a page painted at four times the area to cut one figure out of, around 350MB of canvas for a 24pt logo, and a JPEG several times larger than the vision provider will even keep. Both limits are now honoured whatever display you are on.

## [7.5.2] - 2026-08-07

### Fixed

- **Changing your vision model billed a scan for every text page in the document.** Switching it re-indexes, and re-indexing cleared the text of every page it was given — which is every page, including the ones whose words came out of the PDF's own text layer. That text is free and re-extracted on each open; wiping it made those pages look unindexed, and a page with no usable text is exactly what gets sent to vision. On a two-hundred-page text document, changing one setting meant paying to look at pages that were never scanned in the first place. Only vision-produced text is cleared now, so the pages that had a text layer keep it and the indexer skips them before it reaches a billed call.

## [7.5.1] - 2026-08-07

### Fixed

- **The page you scrolled to could render after the pages you scrolled past.** A high-priority render was inserted ahead of the first background item in the queue — which puts it *behind* every high-priority render already waiting — unless the queue happened to contain no background work at all, in which case it went to the front instead. Two orderings for the same request, chosen by something unrelated to it, and the slower one is the ordinary case: thumbnails are queued whenever the sidebar is open. The newest visible page now goes first either way.
- **A document with a pipe in its filename re-rendered every page, every scroll.** The preview cache keys a bitmap as `path|page|scale|quality|dpr` and read it back by splitting on the separator from the left — so a pipe inside the path shifted every field along and no lookup ever matched, while the bitmaps sat in the cache untouched. It reads from the right now: the four trailing fields have a known shape, the path does not. (A pipe is a legal filename character on Linux and macOS.)

## [7.5.0] - 2026-08-07

### Fixed

- **A page that was not re-sent still re-sent its marks and links.** 7.3 stopped the same page's text being handed over twice in a turn; the attachments beside that text never learned about it. The range reader gathered marks and links across everything it was asked for, not what it actually returned, so a repeat read came back as eleven one-line markers followed by every mark on all eleven pages. Attachments now belong to the pages a result carried.
- **A marked passage was sent twice in the same result.** A mark's text is, by its own definition, words from the page being read — and on this path it was carried whole, up to 500 characters of it, next to the page text it came from. The document survey had worked this out long ago and kept a 120-character snippet; the read path never got the same treatment. It does now. Your own note is never truncated: unlike the passage, it exists nowhere else.

### Changed

- **One file per tool.** 7.4 moved the six document tools out of the agent file and into a single 1,106-line one, which shrank the agent and left the pile intact. The reason that mattered rather than merely looked untidy is the bug above: the two readers sat two hundred lines apart and disagreed about what a page ships. The reading layer they share is now one module, attachment assembly is another that both call, and each tool is its own file of 73–168 lines.
- **Conversation search and keyboard navigation moved out of the chat panel** into one hook and a small component — they always shared a focus mechanism. The panel had grown to 839 lines and become the largest component in the app, because two consecutive releases each had a good reason not to split it while adding something to it.
- **Dependencies brought up to date** — four patch releases including the AI SDK. TypeScript 7, Vite 8 and the React plugin remain their own rounds.

### Notes

- Conversation branching will not be built. It was deferred four rounds running, which is a decision nobody had stated, so: in a document reader the need to keep an old answer and start a second branch is far weaker than in a coding agent, and the cost is turning a conversation from a chain into a tree along with its migration and its UI. Editing and resending covers the case that actually comes up — the previous question was aimed wrong. It will not appear in future reviews.

## [7.4.0] - 2026-08-06

### Fixed

- **Three settings controls had no accessible name.** The API key box and both model pickers were a `<span>` of label text next to a control, with nothing connecting them — a screen reader announced the model picker as "gpt-4o", with no indication of what it selects. The primitive that fixes this was added two releases ago and then used nowhere; its own comment said it existed because "some had `htmlFor` and some did not", and that stayed true because nothing adopted it. Every field in the app now goes through it, including the one whose markup was moved in 7.3 with the defect intact.
- **The document survey sent about 1,273 tokens of numbers nothing could act on.** Every call returned the character count of all 200 pages. What planning needs was already in the same result — the document's total length, whether it needs chunking, and which pages are unreadable, or carry figures, tables, links or your marks — and the readers handle chunking themselves. What replaces it is the handful of densest pages, which at least points somewhere; the full list is still one flag away.
- **Five standing notes were resent with every tool result.** 7.2 moved one of them into the system prompt and left the rest: a ten-page read over pages with links and marks repeated the same two sentences ten times. They are now stated once, where they are sent once and land inside the cached prefix. The two notes that remain in results are the ones that genuinely vary — a quota reached, a page that changed under a read.

### Added

- **Search inside the conversation.** The find chord, while the assistant panel has focus, searches what you can actually see — not folded reasoning or tool machinery, which would send you to a turn where the word is nowhere on screen. Enter and Shift+Enter cycle the hits and wrap; the conversation walk added in 7.3 deliberately does not wrap, because stepping through hits is a loop you are cycling and walking a conversation is not.

### Changed

- **The agent file is 274 lines instead of 1,347.** The six tools and the reading layer they share moved to their own module, leaving the prompt and the loop configuration behind. That file was the largest in the repo and the one you had to open to change either how a tool reads or how the loop runs — and 7.3's duplicate-read bug happened inside it, between two readers two hundred lines apart.
- **Tool results have a declared shape.** There was none: six tools assembled objects at thirty-one separate return sites, with nineteen kinds of field on one and one on another. Both problems fixed above lived in that gap, because nothing showed in one place what the tools actually put into the context. The type says that standing instructions do not belong in a result — which is the mistake it exists to make visible.
- **Six more buttons went through the button primitive**, and the ones that should not are now written down beside it: backdrops have no chrome by design, menu rows are styled by the popover they sit in, and a page thumbnail or a recent-file card is content you click rather than a button.

### Notes

- Withdrawn from two earlier reviews: `resumeStream` does not apply to this product. It resumes a server-side stream after a client reconnect, and the agent runs in the renderer with no server and no stream store; the reload case was already handled. It was listed as an unused capability twice without anyone asking whether it fits this architecture.
- A comment justifying the survey's preview flag claimed 200 previews cost about 40,000 characters and ten thousand tokens. Measured, it is 19,693 characters and about 4,900. The number is corrected in place — a figure used to argue for a design should be one that was measured.
- Branching a conversation is deferred a third time. It is the only outstanding item that changes the shape of the stored conversation, from a chain to a tree, and it should not ride along with anything else.

## [7.3.0] - 2026-08-06

### Fixed

- **7.2's "the same page is never bought twice" was not true of the tool that reads pages.** The ledger of pages already handed over lived entirely inside the range reader, so `read_pdf_page` — the most-called of the six tools — neither consulted nor updated it. Of the four orderings, only range-then-range was actually deduplicated; the example the change was written for, a range read followed by a single page inside it, was one of the three that still paid twice. The ledger now sits beside the budget where both readers reach it, and a repeat is answered before the page is fetched, so it costs neither the tokens nor — on a page with no text layer — a second billed vision call. A page cut short is still continuable.
- **Withdrawing the outline tool mid-run cost more than it saved.** 7.1 dropped `document_outline` from the active tools once it had been used, to avoid carrying its schema. But the tool block sits ahead of the messages in the request and prompt caching matches on an exact prefix, so changing it threw away roughly 1,400 tokens of cached prefix on every remaining step to save about 150. The tool set is now fixed for the run, and the "the tree is already above you" nudge rides in the outline's own result, where it cannot invalidate anything. The usage panel's cached-token figures show the difference.
- **The search tool documented a default it had not used since 7.1.** Its `maxResults` still said "default 50" after the default became 12 — a false statement in the prompt, which is what the model reads when deciding whether to pass the parameter at all. Every stated default is now interpolated from the constant it describes, and a test fails if one is ever written out by hand again.

### Added

- **Alt+Up and Alt+Down walk the conversation.** The command palette covered every global action while the conversation itself could only be moved through with the mouse — which is worst exactly where it matters, twenty turns into a long document session. Focus moves a whole turn at a time, does not wrap at either end, and stops the view from snapping back to the newest message once you have left it.
- **Tests for the per-page deduplication, which shipped in 7.2 with none.** That absence is why the gap above survived a release: nothing asked whether the guarantee still held through a different tool. The new tests ask it per pair of tools rather than per implementation.

### Changed

- **Dependencies brought up to date** — seven patch releases including the AI SDK. The three major upgrades available (TypeScript 7, Vite 8, the React plugin) are each their own piece of work and are deliberately not riding along with product changes.
- **The panel convergence is finished, mostly by deciding not to convert things.** Of the 33 rules still declaring their own surface, almost none should be panels: some are inputs and tracks, three are card-shaped `<button>`s that would lose their semantics as a div, one is a `<details>`, and the rest are chips, code, kbd and a speech bubble. That reasoning is now written down beside the primitive so the count does not read as a to-do list. Five rules turned out to have no call site left at all and were removed.
- **The settings panel gave up its provider grid and its API key field** — 814 lines to 748, with the key-visibility toggle moving into the field that owns it.

### Notes

- One finding from this release's own review was withdrawn on a second look: clickable page citations were reported missing and are in fact fully implemented and tested, in files the first check did not open. That mistake and the deduplication gap above are the same error in opposite directions — concluding from one place that something holds everywhere.
- Splitting the settings panel is only partly done. What remains large there is state, not markup: the two async actions touch fifteen pieces of it, and hoisting them would trade a hundred lines for a parameter list nobody could read.
- `scripts/find-dead-css.mjs` reports 75 further class names with no use in the app. It reports rather than deletes on purpose — the first pass flagged rules that are assembled at runtime, and one that pdf.js writes into the DOM itself. Working through them is its own round.

## [7.2.0] - 2026-08-06

### Fixed

- **The same page could be bought twice in one answer.** The read budget counted characters but never recorded *which pages had already been returned*, so `read_pdf_range(10, 20)` followed by `read_pdf_page(14)` put page 14's full text into the context a second time and billed for it — and the duplicate was usually recent enough to survive in-run compaction untouched. A repeat now comes back as one line pointing at the copy already above it. The model loses nothing: the text is still in the conversation.
- **The in-run keep window had a floor of 24,000 characters per step.** It kept the four most recent tool results regardless of size, which treated a six-page range and a half-page read as equally expensive. It now keeps recent results up to a character budget, so an ordinary two-step read is never shortened while it is still being reasoned over and a run of large reads no longer carries four full pages on every remaining step.
- **Every tool result carried a paragraph of standing instructions.** The note about unindexed pages was 265 characters attached to two kinds of result — about a tenth of a default search's tokens, resent on every call, saying the same thing each time. The standing prose is now in the system prompt, where it is sent once and sits inside the cached prefix; results keep only the short part that actually varies.

### Added

- **Two or three things worth asking next, at the end of an answer.** Derived from what the run did — the section after the pages it read, the pages no search can reach, the passages you marked — not from a model. Every other agent that offers follow-ups pays for a second generation to invent three lines of text, and the last two versions were spent removing exactly that kind of cost. The document already knows what comes next, and asking it costs nothing.

### Changed

- **Spacing is on a scale.** 413 declarations used twenty different pixel values — 6px was more common than 12px, 10px more common than 16px — none of them chosen, each written next to the thing it padded. Seven named steps now cover it, and 388 declarations moved onto them; what is left is hairlines and a few deliberate layout offsets. This is the one change in this release that alters visual density, and it wants checking on a real screen.
- **The panel primitive is actually used.** 7.1 added `Panel` and then changed no call sites — its real usage count across the app was zero, while 79 CSS rules each defined a surface for themselves. The loading card, the search results, the confirm prompt, the mark note and the command palette now take their background, border and radius from one of three tones, and their own rules keep only what is local to where they sit.

### Notes

- Two candidates were deliberately not converted. The drop target is a dashed accent box and the settings callout is a warning-tinted strip: neither is a plain surface, and forcing the primitive onto them would have meant a tone fighting the panel's own colors. `.anchored-popover` was also left alone — it is already one shared definition covering five popovers, with a mutation-checked test guarding the transparency regression that shipped in 6.0.0, and moving its surface into JSX would have moved that guarantee out of where the test can see it.
- The review that produced this release proposed generating the follow-up suggestions with the SDK's structured-output support. That was not done: it would have restructured the answer stream to buy three lines of text that can be derived for free.

## [7.1.2] - 2026-08-06

### Fixed

- **Four controls came out of 7.1's shared-input work looking wrong.** The page box in the preview toolbar became a 32px bordered field inside a 36px toolbar, having lost the short, borderless, centred, tabular-figures look it needs there. The composer lost `resize: none`, so a drag handle appeared on a box whose height is already driven by the draft. The command palette's search field was forced to a fixed height its own padding overflows. The marks filter ended up with no rule at all, flush against both edges of the sidebar. Each is now the shared control plus only what is local to where it sits.
- **A reply that was only thinking became an empty message.** 7.1 strips reasoning from what is sent, and a run stopped mid-thought leaves an assistant turn with nothing else in it — so stripping produced a message with no content, which providers reject. The send path's empty-message guard runs earlier, so it could not catch this. Those turns are now dropped along with their reasoning.
- **A dialog opened and closed within one tick pulled focus back afterwards.** The focus trap deferred focusing the first control by a tick and never cancelled it, so the timer fired against an overlay that was already gone.

### Notes

- Two other timer and listener sweeps came up clean and were deliberately left alone: `yield-to-ui` clears the fallback it races, and the mark and index stores register `beforeunload`/`pagehide` handlers for the life of the process on purpose.

## [7.1.1] - 2026-08-06

### Fixed

- **Every dropdown in the app has been transparent since 6.0.0.** The usage panel opened as floating text over the conversation with nothing behind it — and so did the chat's overflow menu, the zoom presets and the model list. Removing the page-edge click targets in 6.0.0 merged their leftover selector onto the popover rule, leaving `.preview-canvas-wrap:hover .anchored-popover`: a popover only had a surface while the pointer happened to be inside the preview canvas. Four releases shipped that way.
- **Copy and Regenerate were reachable only from a few pixels.** They appeared when the pointer entered the thin footer strip at the bottom-right of a reply, which reads as buttons that do not work rather than buttons that were not found. They now appear when the pointer is anywhere on the message.
- **Copy could fail silently in some webviews.** `navigator.clipboard` needs a secure context and is not present everywhere a desktop build runs; when it is missing the call threw and the button looked like a no-op. There is a fallback now.
- **A failed tool run looked like a successful one.** The class marking the failure was applied from 6.x onward and never had a rule. The error line under the message editor and the raw provider metadata in the usage panel had the same problem: markup with no styling behind it.

### Added

- **A guard for the declarations the app cannot lose.** jsdom has no layout engine, so component tests cannot see any of this — and every rule now asserted has already broken in a shipped release: the popover's surface, the scroller's height (6.0.0's unscrollable document), the page clipping its own overlays, the focus rings, and reduced motion. The assertions read the stylesheet as text, which is crude and is the point: they are what stands between a careless edit and a release where a whole surface is invisible.

## [7.1.0] - 2026-08-06

### Fixed

- **Every question re-bought the previous questions' thinking.** Reasoning is produced as billed output, kept with the message so its fold can be opened — and then sent back as input on every later turn, because a stored reasoning part converts faithfully into reasoning content. Ten turns in, each question was paying for nine turns of old deliberation that the answers beneath it had already made unnecessary. Reasoning is now stripped on the way out; the fold on screen and the saved transcript are untouched. (This only ever affected people who turned thinking on — which is to say, people on the most expensive models.)
- **A conversation had no ceiling, only growth.** Tool results were compacted between turns, but the questions and answers themselves accumulated until a long session hit the model's context limit, which arrives as a failure rather than a gradual degradation. Older turns now fold into a single line naming what they were about, assembled locally — paying a model to summarize a conversation in order to save money is not a saving.
- **One search cost about 3,300 tokens by default.** Fifty hits, each with 240 characters of surrounding text. A model picks where to read from the first handful, so the default is twelve hits with 160 characters of context; `maxResults` is still there for when the long list is genuinely wanted, and `truncated` still says more exist.
- **The whole transcript re-rendered on every streamed chunk**, re-parsing the Markdown of every message on the way. Updates are throttled to roughly one per frame, which is all a screen can show.

### Added

- **A plan, not just a step number.** A run over a document has a shape — survey, locate, read, answer — and 7.0's counter said how far along it was without ever saying through what. The four phases are now shown with the current one marked, derived from what the run has actually done rather than from a plan the model was asked to declare (which would be another billed generation, and one it is free to ignore).
- **Sending during a run redirects it** instead of being refused. Changing your mind used to cost the whole run; now the pages it had already read stay in the local cache, so the replacement run picks them up for nothing and only the model call is repeated. The Stop button becomes Send instead as soon as there is something typed.
- **Steps show how long they took.** "Stuck" and "reading something large" looked identical.
- **A shared text input, and a shared panel.** Fifteen CSS rules each defined a full input box — border, radius, background, height, focus ring — for the composer, the settings fields, the page jump, the search box, the mark note. Every text input now comes from one component, with a `Field` that ties a label and its hint to the control for screen readers. Two remain outside it, and both are genuinely something else: a custom select trigger and a checkbox.

### Changed

- **The index tool retires once it has been used.** Its tree is in the transcript after the first call, so continuing to offer it costs its schema on every later step and invites a re-read. Tools are also offered in the order a document run reaches for them, which steers the choice without spending prompt on saying so.
- React updated to 19.2.8. Every other dependency was already current.

### Notes

- **Scanning a page still does not ask first.** The SDK's tool-approval mechanism would fit — a vision scan is the one action here that costs money — but per-page prompting is unusable on a scanned document, and the per-question allowance already bounds it. Left as it is, deliberately.

## [7.0.0] - 2026-08-05

### Fixed

- **A question re-sent the same pages up to twenty times.** A tool loop carries every earlier result forward on every step. Between turns that was already handled — a finished turn keeps `[Read page 12, 5,800 chars]` rather than the page — but *inside* a run every page stayed at full size for all remaining steps. A twenty-step run over six-thousand-character pages carried about 1.26 million characters of input, roughly 1.2 million of them the same pages again. Reads the model has moved past are now shortened mid-run to the same one-line summary; the four most recent are left whole, and the page text is still in the local cache if it is wanted again.
- **The prompt's cached prefix was thrown away on almost every turn.** The system prompt is the first block of a request and providers cache on an exact prefix — and it carried "the user is viewing page 47". In a reading tool that changes constantly, so each turn re-charged the entire conversation at full price. The per-message context now rides on the newest user message, leaving everything before it identical from turn to turn. **Tokens served from cache are now shown in the usage panel**, because the absence of that number is why nobody could see this.
- **The document index cost about ten thousand tokens whether or not anyone wanted it.** `document_outline` returned a 160-character preview of every page, up to 200 of them, in a single result — which the loop then resent on every later step. Previews are opt-in now and shorter; the section tree and per-page lengths, which is what planning actually uses, are unchanged.
- **Every step of a run reasoned as hard as the last one.** "Read page 14 next" was given the same reasoning effort as turning twelve pages into an answer. Fetching steps now use a low effort and the step that writes the answer gets the configured level back.
- **A reply had no length ceiling at all.** There is now a generous one, so a generation that runs away costs a bounded amount of money and time.

### Added

- **A shared button.** There were twenty-one button class names — `btn`, `icon-btn`, `settings-btn-primary`, `stop-btn`, `mark-ask-btn`, `toolbar-btn` and on — each with its own padding, height, hover and focus. None was wrong alone; together they meant no two buttons in the app were quite the same, which is what roughness looks like up close. All 44 buttons now come from one component with four intents and three sizes. Where a class remains it carries placement or a reveal-on-hover, not what a button is.
- **The steps of a run lead back to the pages they read.** The tool list showed "read page 12" as dead text while the "pages read" trail beside it was clickable — the same information, one of the two navigable. Every step that went to a page is now a link to it, and a failed step is marked as one.
- **A step counter while the agent works.** A twenty-step run showed one line that changed wording occasionally, with no sense of progress.

### Changed

- **The AI SDK and pdf.js are current again**: `ai` 7.0.14 → 7.0.52, `@ai-sdk/react` 4.0.15 → 4.0.55, `@ai-sdk/openai` 4.0.7 → 4.0.30, `pdfjs-dist` 6.1.200 → 6.2.108, `lucide-react` 1.23 → 1.28. The version range always allowed these; the lockfile held them back, so what shipped was thirty-eight patch releases old. Among them: per-step model settings (which the reasoning change above needs), tool parts surviving repeated call ids across steps, and errored replies staying loadable from a saved session. `repairToolCall` is no longer used under its `experimental_` name.

## [6.3.0] - 2026-08-05

### Fixed

- **Six CSS variables did not exist, and four of them were visible.** `var(--x)` with no fallback is silent: the declaration is dropped, so a colour quietly inherits and a background quietly goes transparent. In the light theme the **Mark** button on a selection was white text on a near-white surface — an empty rectangle. The note field on a mark and the edit box on a sent message had no background of their own. Hover and selected states in the outline and the sidebar tabs never brightened, which is what made them feel like they had not registered. The names were all from an earlier vocabulary (`--text-primary`, `--bg-primary`, `--bg`, `--radius-sm`); they now point at the tokens that exist, and `npm run check:css` fails the build on the next one.
- **Marks written off the page before 6.2 still drew over the neighbouring page.** 6.2 stopped a region drag from running past the page edge, but only where marks are made — every mark already in a file kept its out-of-bounds rectangle. Rectangles are now clamped to their page when drawn, so old marks land on the page they belong to, and a page clips its own overlays.
- **The buttons on a text selection stayed pinned to the window while the document scrolled.** Their position was measured once, and scrolling does not fire a selection event — so the passage slid away and the buttons did not follow. They now track the page. (The mark itself was always placed correctly; only the buttons drifted.)
- **The second selection button was positioned by the pixel width of the first one's English label.** A hard-coded 74px offset meant every other language stacked the two buttons or left a gap. They are one laid-out row now.

### Added

- **Ask about a mark.** Marking a passage in order to ask about it is the reason to mark it, and the only way to do it was to find the page again, find the passage again and select it again. Each entry in the marks sidebar now has an action that puts it into the composer, with its page number — a region mark with no words says where instead of what.

### Changed

- **The design system is now the one the stylesheets use.** It existed in `tokens.css` and almost nothing referenced it: 193 rules set a font size in pixels and 13 used a token. Type is six steps, and the bottom of the scale is 11px — the 27 rules at 10px and 3 at 9px are gone, because this is a tool for reading. Corners are three steps and a pill, where ten different pixel values had accumulated. Icon glyphs sized in pixels are deliberately left off the type scale: they are pictures, not text.
- **`AppV3.css` is gone**, merged into `App.css`. The name recorded which iteration of the shell it was, which stopped meaning anything once there was only one — and keeping it separate let the same selector be written twice with the winner decided by import order. Nine such collisions are resolved, including a toolbar button whose height was set in one file and its padding overridden from another, and a full copy of the light theme that had drifted from the real one.
- **38 rules that styled nothing were removed** — leftovers from three generations of shell (an old chrome, an old citation block, a session selector). Class names that are built up at runtime were left alone.
- **Motion respects `prefers-reduced-motion`.** Every transition here decorates something that is already correct without it, and the operating system already knows who does not want it.

## [6.2.0] - 2026-08-05

### Fixed

- **A region marked while the document scrolled landed in the wrong place.** The drag recorded its starting corner in window coordinates and read the page's position again only when the drag ended. Pointer capture holds pointer events but not the wheel, so scrolling mid-drag left those two in different frames of reference and shifted the whole rectangle by however far the document had moved. A drag is now measured in the page's own pixels, which cannot drift.
- **A region dragged past the edge of its page produced a rectangle outside that page.** Pointer capture keeps the whole drag on the page it started on, so it can be dragged onto the next page or into the gutter, and nothing clamped the result — the mark landed off the page and, since a page does not clip its contents, drew over its neighbour. A region now stops at the edge of the page it belongs to, and a drag entirely off the page marks nothing.
- **Home and End did nothing from within the first or last page.** They asked to go to page 1 or page N, and going to the page you are already on is not a move — so from halfway down page 1, Home was a dead key. They now go to the start and the end of the document, which is what they mean once a document scrolls.

### Added

- **The interface can be tested.** Until now not one of this app's 50 components had ever been rendered in a test: 424 tests, all of them over pure functions. That is the blind spot 6.0.0's unscrollable scroller shipped through, and where every 6.1 defect lived. There are now 24 tests that mount real components — the scroller virtualizes, reports the page the viewport is on, measures a bounded window, releases its container reference, and holds its pages still while scrolling; a region drag survives a scroll and stops at the page edge; Home/End and the arrow keys do what they say; and a settled page skips everything scrolled past. Each was checked against the defect it describes: reintroduce the bug and the test fails.

### Notes

- **jsdom has no layout engine.** It runs components, not CSS, so the specific failure in 6.0.0 — a flex child collapsing to zero height — still cannot be caught this way. What these tests cover is behaviour and collaboration, which is where three of 6.1's four defects were. Real layout still needs a real window.
- PostCSS (a build-time dependency of Vite) updated to 8.5.25, clearing a path-traversal advisory. It never shipped in the application.

## [6.1.0] - 2026-08-04

### Fixed

- **Scrolling through a scanned document could spend one billed vision call per page.** The preview indexes the page you are on when that page has no text of its own, and that call is not covered by either scan quota. While the preview flipped one page at a time, a click cost at most one call; once the document scrolled, the current page changed continuously, so scrolling once through a 200-page scan could bill up to 200 calls, unattended and without the confirmation the "scan every unscanned page" command asks for. The page you are looking at is now the page you have stopped on — half a second of stillness — and the pages you scroll past cost nothing.
- **Every mounted page re-rendered on every scroll event.** Each page received a freshly built overlay function on each render, so the memo meant to hold them still never matched, and each frame of a scroll re-reconciled every mounted page along with its highlight, mark, link and region layers. Pages now receive one shared function, and the scroll position is committed at most once per frame.
- **Opening a document measured every one of its pages.** A thousand-page document meant a thousand page loads in the background, none of which the reader had asked for. Pages are now measured around the window being read and as the reader moves; unmeasured pages are laid out at the first known size, as they already were.
- **The preview kept a reference to its scroll container after it was unmounted.** React 19 stops calling a ref callback with `null` once that callback returns a cleanup function, so the reference outlived the element — which is what decides whether a text selection belongs to the preview.

### Notes

- Fit-width now fits the widest page **measured so far** rather than the widest in the document, so reaching a landscape page mid-document narrows the column once. Measuring every page up front to avoid that is the unbounded chain removed above.

## [6.0.1] - 2026-08-04

### Fixed

- **6.0.0 could not change pages.** The scrolling container was sized by flex inside a row flex container that aligns its children to the top, so its height collapsed to the height of the whole column — leaving nothing to scroll. The page number moved and the view did not. It is now positioned against its wrapper and does not depend on the wrapper's flex alignment.
- **Zoomed past the window width, the left edge of the page was unreachable.** The column is now at least as wide as its widest page rather than always the width of the window.
- **The OS keychain was asked for the API key on every read.** Settings are resolved once per vision-indexed page, so indexing a scan meant a keychain round trip per page — and on macOS, where an unsigned build is a new application to the system after every update, a login-keychain password prompt per page. The key is now resolved once per session and forgotten whenever it is saved or removed.

### Notes

- **The repeated keychain and folder-permission prompts after each update are the unsigned build.** macOS ties keychain access and folder permissions to an application's code signature; an unsigned build's identity changes with every version, so the system treats each update as a different application and asks again. A Developer ID signature is stable across versions and both prompts stop. Signing needs credentials only the repository owner can add.

## [6.0.0] - 2026-08-04

### Changed

- **The document scrolls.** PageWise drew one page at a time and flipped between them: the wheel was a gesture that turned a sheet, not a scroll. A paragraph that crossed a page break had to be read in two halves, two facing numbers could not be compared, and finding a half-remembered figure meant clicking through the document a page at a time. Every page is now one continuous surface. Pages are virtualized, so a thousand-page document still holds only the pages you can see and their neighbours.
- **Page Up/Down move by a screenful** rather than by a sheet of paper, which is what they mean when a document scrolls. Home/End go to the first and last page; the arrow keys still move page by page.
- **A selection knows which page it is on**, rather than assuming the one the app called current. That is what makes marking work while the neighbouring page is also on screen.

### Removed

- The page-flip wheel gesture and its thresholds, the page-turn animation, and the click targets on the left and right edges of the page. All of them existed to turn a sheet.
- `prefetchPage`, `resolveFitWidthScale` and `hasPageCache`: the first warmed the next sheet, which mounting a neighbour now does; the second fitted one page, where the column fits its widest.

### Notes

- Fit-width now fits the **widest** page in the document rather than the current one, so a landscape page in the middle no longer reflows every page around it as you pass.

## [5.2.0] - 2026-08-04

### Added

- **Windows and Linux builds.** Every release now carries an `.msi` and an `.exe` installer for Windows and an `.AppImage` and `.deb` for Linux, alongside the macOS `.dmg`. Nothing in the code needed porting — there is not one platform-specific block in the Rust, and all three keychain backends were already compiled in — the release only ever built on macOS. Linux is built on Ubuntu 22.04 rather than the newest image, because a binary's glibc floor is the image it was built on.

### Changed

- **A failing platform no longer cancels the release.** The three builds are independent and the release publishes whatever succeeded, so one broken runner costs one installer instead of the whole version. A release with nothing built at all is still refused.
- **Everything that can fail without compiling now runs first** — tag/VERSION agreement, the CHANGELOG section, the secret scan and the tests — so a mistake there costs seconds rather than three platform builds.

### Removed

- `isEmbeddingCapableProvider`, left behind when semantic retrieval was pulled. Nothing had called it since.

### Notes

- **Still unsigned on every platform.** macOS Gatekeeper and Windows SmartScreen both block a first launch; README says how to get past each. Signing needs credentials that only the repository owner can add.

## [5.1.0] - 2026-08-04

### Fixed

- **A scanned page could not be marked at all.** Marking required selecting text, and a scan has no text layer — measured, zero selectable runs — so on exactly the pages vision indexing pays for, and on every figure and chart, nothing could be marked. Turn on region marking in the preview toolbar and drag a box instead. A region with nothing readable in it keeps an empty snapshot rather than the extractor's `[Image: …]` marker, which would have read as though those were the words on the page.
- **Release pages showed only the pull request title.** Every release body was GitHub's generated "What's Changed" line and nothing else, so everything the CHANGELOG says about a version stayed in the repository, where nobody downloading a build would look. The release now leads with that version's CHANGELOG section, and a version with no section fails the release before the build rather than publishing empty notes.

### Added

- **The document index lists the marks themselves**, not only which pages carry them. Asking the assistant to summarize what you marked previously cost one page read per marked page, for text already held in memory.
- **A filter box in the marks sidebar.** Notes are your own words and are in no search index — ⌘F covers the document, deliberately not this — so past fifty marks "where did I write that" had no answer.
- **Export marks on their own**, rather than only as a section at the end of the full document export.

### Changed

- **A region mark is drawn as an outline, not a wash.** Filling it would hide the figure it was drawn around, which is the thing it was drawn to look at.

## [5.0.0] - 2026-08-04

### Added

- **Marks.** PageWise was read-only: you read, you asked, and closing the document left nothing on it. Select a passage and mark it — with or without a note. Marks persist per document, list in the sidebar in page order, and come out with the Markdown export.
- **The assistant sees what you marked.** A marked passage is the strongest signal in a document of what its reader cares about, and it appears nowhere in the page text. Page and range reads return the marks they cover, and the document index lists which pages carry them. The assistant cannot create or change marks.

### Changed

- **A multi-line selection highlights line by line** rather than as one block over the paragraph, which would also cover the first line's left margin and the last line's right margin.
- **The outline tab is disabled rather than hidden** on a document with no recovered headings, now that the sidebar tabs are always shown so marks can be reached.

### Notes

- Marks are anchored on page geometry, never on text. Matching quoted text back to the page was measured first and rejected: page text and text positions come from different extraction paths that disagree, so only 24% of sentence-length quotes could be located, and even a 15-character anchor landed 71% of the time.
- A mark survives the file changing under it. The page-text cache discards itself on a file change because it can be recomputed; a mark cannot, so it is kept and flagged — the rectangle may point at the wrong place now, but the snapshot still says what was marked.

## [4.4.0] - 2026-08-04

### Added

- **The assistant can see where a link goes.** A hyperlink's destination lives in the PDF's annotations, never in the page text, so a page reading "See the specification and PageWise." gave no hint that two links were in that sentence. In one 117-page test document, 16 of 29 destinations could not be recovered from the text at all. Page and range reads now return the links on those pages, each with the line it sits on, and the document index lists which pages carry them.

### Changed

- **A clickable link in the preview announces the sentence it belongs to**, not just its raw address — for a link whose visible words are "the specification", reading out the URL was the least useful thing available.

## [4.3.0] - 2026-08-04

### Fixed

- **Searching a chapter name mostly found the chapter name.** Running headers arrived as body text, so a query for a heading matched the header printed at the top of every page in that chapter — 3 of 5 hits for one heading in a 117-page test document, each faithfully highlighted on the page. Lines that open or close a page, repeat in that position across several pages, and are short are now dropped. A heading is never dropped, whatever it repeats: one chapter in that document is both a title and, on the pages after it, a running footer.

### Added

- **The assistant is told which pages carry a figure.** `read_figure` shipped in 4.1 with nothing pointing to it — the document index listed pages with tables but never pages with figures — so the tool could only be reached by guessing.

## [4.2.0] - 2026-08-03

### Added

- **`read_section`** — the assistant can read a chapter by its heading instead of converting the outline it was just given back into page numbers and guessing where the section ends. A heading owns everything up to the next heading at its level or shallower, so a subsection no longer cuts its parent short. Boundaries come from headings recovered from the page text, so on a document whose headings are not visually distinct they can be approximate; reading by page range is still there for that.

### Fixed

- **A search hit could appear not to highlight.** Text runs with no width — 75 of 23,107 in one test document — produced an invisible box. They are now skipped at the source.
- **A heading pointing past the end of a document produced a page range over pages that do not exist.** Such an entry cannot describe a section, so it now yields nothing rather than an invented range.

### Removed

- The thumbnail sidebar's collapse rail, which could never render: its only caller passed `collapsed={false}`.
- `pdfType` and `confidence` from the data sent to the interface. Both remain in use inside the Rust side, where they decide whether a scan skips text extraction; one was assigned and never read, the other was sent and dropped.

## [4.1.0] - 2026-08-03

4.0 collapsed document parsing into a single call, but half of what that produced had no consumer: the outline was used only by the assistant, links and figure boxes were parsed and then ignored. This release adds no parsing — it connects what was already there.

### Added

- **Chapter navigation for documents with no bookmarks.** Most PDFs carry none, which left the thumbnail strip as the only way through a long document. The sidebar gains an outline tab, shown when the document has headings; the section you are in is highlighted and follows you.
- **Search results show where the hit is.** Clicking a result used to jump to page 42 and leave you to find the phrase. The hit is now marked on the page. The box covers the line rather than the exact characters — the extractor reports text runs, not glyph positions — and a phrase broken across two lines is not marked at all rather than marked in the wrong place.
- **The links inside a PDF are clickable.** Links outside the app's scheme allowlist are not drawn at all, and following one asks first and shows where it goes: a document's URLs are untrusted input.
- **`read_figure`** — the assistant can look at a single figure instead of sending the whole page to the vision model. Figures are ordered by size, decorative images under 24pt are skipped, and each call draws on the same per-question scan allowance as reading an unreadable page.

### Removed

- The `image` and `tempfile` crates, which had no references left in the Rust source.

## [4.0.0] - 2026-08-03

The document pipeline was replaced. Opening a PDF parses it once and produces everything the app needs from it — per-page Markdown, a chapter outline, hyperlinks and figure boxes — instead of pulling text, page counts and bookmarks from three different places.

### Changed (breaking)

- **PDF text extraction was replaced.** One parse now produces everything PageWise needs from a document — per-page Markdown, a chapter outline, hyperlinks and figure boxes — instead of pulling text, page counts and bookmarks from three places. Measured against the previous extractor on a 117-page textbook: 39% more text recovered, and 1.33s → 0.49s to open.
- **Tables keep their columns.** A financial table's cells used to arrive run together — `1,284` and `1,141` extracted as `1,2841,141` — which reads as one number that is wrong, with nothing on screen to suggest it. Page text is now Markdown, so the table survives into the answer.
- **In-document search reads the text, not its markup.** ⌘F and the assistant's search normalize Markdown first, so a query for a table cell matches and the quoted snippet is the row rather than a line of pipes.

### Added

- **Chapter navigation for documents with no bookmarks.** Most PDFs carry none — a 117-page textbook in the test fixtures carries zero — which left the assistant with per-page character counts and a 160-character preview to navigate by. Headings recovered from the page text now give it a real section tree; authored bookmarks still win where a PDF has them.
- **Export document as Markdown** (command palette). The page text is already Markdown, so the export preserves headings and tables; page boundaries are kept as HTML comments.
- **Selecting a table quotes it as a table.** "Ask about this" used to send whatever the text layer concatenated; it now re-reads the selected region, so a selected table arrives with its columns intact.

### Fixed

- **Freshly extracted text could overwrite text you had paid for.** Page versions were compared by length alone, and native extraction is reliably longer than a vision transcription of the same page — so a vision result could be discarded the moment it landed, and again on every reopen. Provenance now outranks length.

### Removed

- The `pdf-extract` dependency, and with it 72 transitive crates. Along the way: `getPdfPageCount`, `pdf_page_count_cmd` and `extractAllPageTexts`, none of which had callers, and the PDF-extract cancellation helpers, which have nothing left to cancel.

## [3.6.1] - 2026-07-29

Closes the loose end in 3.6.0: the scan budget it introduced governed only the background sweep, so it did not actually bound what PageWise could spend.

### Fixed

- **The assistant can no longer scan an unlimited number of pages while answering one question.** An agent page read indexes on demand — deliberately exempt from the sweep budget, so the page you asked about is never reported blank — but that exemption was per page and unbounded per run: asking about a 300-page scan walked the document one billed vision call at a time, and setting the budget to *Off* did not stop it. Agent-triggered scanning now has its own per-question ceiling (default 20 pages). On reaching it, the read tools return `scanLimitReached` and the model is told to answer from what it has and say some pages are unscanned, instead of retrying.
- **The prompt no longer steers the model onto the uncapped path.** The note attached to unindexed search results advertised reading those pages as free ("this triggers on-demand indexing"); it now states that each such read is a billed call drawing on a limited allowance.

### Added

- **Settings → General → Scanning** now has two controls, because the two kinds of spend are not the same thing: *Automatic scan budget* (pages the app may scan unprompted, per document) and *Assistant scan limit* (pages the assistant may scan per question). Either can be set to Off independently.
- **The chat offers to scan when it matters.** The unscanned-page count was previously visible only inside agent tool results, with no user-facing remedy but a command-palette entry. When the open document has pages with no text, the chat now shows the count with a one-click scan action (dismissible per document).
- The usage popover reports **scan calls** for a reply. Vision is billed per page image, so the request count describes the spend in a way the token totals do not.

## [3.6.0] - 2026-07-29

The first feature release since 3.5.10. One theme: **index once, pay once, and know what you paid.** Vision indexing is the only part of PageWise that spends money per page, and until now every scanned page was re-indexed — and re-billed — on each launch.

### Added

- **Scanned page text is now cached on disk.** Text recovered by the vision model is persisted per document, keyed by the file's modification time and size, and folded back in when the document is reopened. A scanned PDF is paid for once instead of once per launch; a file edited in place misses the cache and is re-scanned rather than being served text from its previous contents. The cache is bounded (24 documents / ~6M characters, oldest-saved evicted first) and a corrupt cache degrades to a miss instead of blocking the document from opening.
- **Settings → General → Scanning** shows what the scan cache holds (documents, pages, approximate size) and can clear it.
- **An automatic scan budget setting** (Off / 20 / 50 / 200, default 50 — the previous hard-coded value). This is the number of pages PageWise may send to the vision model on its own when a document has no text layer.
- **"Scan all unscanned pages"** in the ⌘K palette, with a confirm that states how many pages will be sent (i.e. how many billed calls) and how many scan calls the document has already used this session. This is the fix for search being blind past the automatic budget on a large scan: `search_in_document` only searches indexed text, so on a 300-page scan nothing beyond the first 50 pages was findable. The action is uncapped, explicit, and — because results now persist — a one-time cost per file.

### Changed

- The automatic sweep budget is read from preferences instead of a fixed 50, and `0` disables automatic scanning entirely. On-demand indexing of the page you are actually viewing is unaffected by the budget, as before.
- An explicit re-scan of a document now also drops its persisted index, so the next open doesn't restore exactly the text the user asked to discard.

### Fixed

- Buffered scan results are flushed when a document is switched or closed and on window close, so pages already paid for aren't lost with the process. A failed write returns them to the buffer for the next flush rather than dropping them.

### Notes

- The v3.5.13 entry listed a deferred perf item — large PDFs re-parsing the whole document on each single-page agent read. That note was stale: the Rust-side `PdfCache` (page text keyed by path + file stamp) already serves single-page reads from the parsed result, so single-page reads do not re-parse. No action needed; the note is withdrawn.

## [3.5.15] - 2026-07-18

Three genuine findings that survived a second third-party review's adversarial (refute-first) pass — verified against source; two others (a settings-persist race and a close-flush concern) were assessed as refuted/negligible and left alone, and the review's other two live items were already fixed in 3.5.14.

### Fixed

- **Chat history is no longer deleted for a document that simply fell out of the 10-item recents list.** The v3.5.13 orphan-chat cleanup pruned every chat whose document wasn't in Recent (capped at 10), so opening an 11th document deleted its saved conversation on the next launch. Cleanup now keeps chats for all recents and only trims once the store exceeds a generous cap (100), dropping the oldest non-recent chats — a user must open more than 100 distinct documents before any non-recent history is touched.
- **The "Retry" button now appears when a page's vision indexing fails.** A vision failure (often a transient network error) rendered the hint as a single "open settings" affordance and hid Retry whenever the settings handler was present — i.e. always in production — so the only recovery was to navigate away and back. Retry now shows alongside Settings for any failed index.
- **`search_in_document` now reports pages it cannot match.** Image/scanned pages with no extracted text aren't in the search index, so "no hits" there wasn't evidence a term is absent — but only `document_outline` surfaced that, and the model often searches first. Search results now carry an unindexed-page count/note, matching the read tools' `indexingFailed` signal added in 3.5.14.

## [3.5.14] - 2026-07-17

Fixes six genuine agent-blocking / cost issues confirmed from an independent third-party review of v3.5.12 (each verified against source before fixing).

### Fixed

- **Agent runs no longer hang when the window is hidden/minimized.** The between-tool-step yield chained `setTimeout` inside `requestAnimationFrame`, and an occluded WKWebView / minimized WebView2 pauses rAF — so a run could wedge before its next tool call with no recovery but restoring the window. The yield now skips rAF when the document is hidden and always races a timeout fallback.
- **Tool-capable models are no longer hard-blocked by a heuristic.** The composer blocked sending whenever `isToolModel` returned false, and its regex missed grok / kimi / glm / llama-4 / nova and other tool-capable OpenRouter routes — making the agent completely unusable on them. Sending is now gated only on a missing API key (matching the agent layer's own design intent); the capability warning still shows. The heuristic also recognizes those model families now.
- **Vision-indexing failures are no longer invisible to the model.** A read of a page whose vision indexing failed (missing key / error / 60s timeout) returned an empty string, which the model read as "this page is blank" — and could re-read, re-triggering a billed vision call each time. Read tools now report `indexingFailed` with the reason so the model can tell the user instead.
- **A run stopped by the meta-tool-loop guard now synthesizes an answer** instead of ending on a bare tool call (which surfaced as an empty "no reply"). When a meta-tool spin is imminent, the next step is forced to answer.
- **Page screenshots no longer pile up in every request or bloat the chat store.** On OpenAI-family multimodal models (which, unlike OpenRouter, keep image parts), a screenshot attached to a past turn was re-sent as base64 on every subsequent request (linear growth → eventual request-body overflow and total send failure late in a long chat) and persisted as multi-MB base64. Stale screenshots are now stripped from history before send and before persist.
- **A page read no longer returns blank when a background index sweep for the same page failed.** The dedup fast-path returned early whenever the piggybacked sweep task wasn't aborted — including when it *failed* — so an explicit agent read saw an empty page. It now runs its own indexing pass whenever the page is still un-indexed and the read is live (whether the sweep aborted or failed), at most once.

## [3.5.13] - 2026-07-17

Hardening pass from three fresh review angles (the v3.5.12 diff, a Rust↔IPC contract audit, and a cross-module state-machine sweep). No data-loss bugs found; the fixes below close a real error-reporting gap, a rotated-page selection defect, and a keychain-prompt storm.

### Fixed

- **Real PDF-load errors now reach the user instead of a generic "load failed".** Tauri rejects a command with a plain string, not an `Error`; the load-error path and the extract-cancel detector both tested `instanceof Error`, so "Encrypted PDF requires a password", "File too large", etc. collapsed to an empty/unclassified message. File-touching commands now normalize rejections to `Error`, and both call sites read string rejections too.
- **Text selection on intrinsically-rotated PDF pages (`/Rotate 90/180/270`) now aligns with the page.** The v3.5.12 off-DOM text-layer rewrite dropped pdf.js's `data-main-rotation` marker and the CSS lacked the matching rotation rules, so spans sat over an unrotated layout while the canvas was rotated. Both are now carried over/ported.
- **A blocked/denied keychain no longer triggers an OS-prompt storm.** A background index sweep called into the keychain per page (concurrency 3 × up to 50 pages); once the keychain is known blocked this session, migration and per-read fallbacks stop consulting it until the user reopens Settings.
- The asset-protocol PDF fallback works again — `connect-src` now allows `asset:`/`http://asset.localhost`, so a transient IPC read failure can actually recover via the asset protocol instead of hard-failing the load.
- A stale scope-cancel landing on a brand-new extract (stop a run, immediately send a new message) no longer surfaces a spurious "cancelled" — the fresh request retries once when it wasn't the one that aborted.
- Live activity progress (`onData`) is now generation-guarded like the other stream callbacks, so a buffered progress line can't leak under a document you just switched to.
- Removing the API key mid-index-sweep aborts the background queue once instead of marking every remaining page failed one-by-one.
- The streaming typewriter reveal self-terminates when caught up (no perpetual 12 ms wake-up during idle stretches of a run) while still never resetting on fast deltas.
- Chat export/summary, the Test-connection toast, and startup preference/recent loads got smaller correctness/robustness fixes; an aborted last message's finish time is stamped deterministically at save so its duration isn't inflated on reopen; failed-to-restore recent files are pruned from the list (and report the real cause, e.g. "No such file", not "path not authorized"); orphaned chats (documents no longer in recents) are evicted at startup so the chat store doesn't grow unbounded.

### Security

- `write_text_file` now authorizes writes only via an explicitly-registered parent **directory** (the save-as flow), not by the target file being in the read allowlist — the read allowlist no longer doubles as a write allowlist. `register_allowed_path` grants the asset scope before recording the path and no longer holds the lock across that call, so a failure can't leave the two out of sync.

### Known / deferred

- ~~A perf-only item (large PDFs re-parsing the whole document on each single-page agent read) is deferred: it needs a cached parsed `Document` on the Rust side, which can't be build-verified in the current environment.~~ **Withdrawn in 3.6.0** — the Rust `PdfCache` already keys extracted page text by path + file stamp and serves single-page reads from it, so no re-parse occurs.

## [3.5.12] - 2026-07-17

27-finding hardening pass from three deep-dive reviews (the v3.5.11 diff itself, the document pipeline, and chat-stream/UI internals). Two user-data-loss bugs and a broken selection-geometry contract lead the list.

### Fixed

- **Chat: send-time history repair can no longer delete the message the user just typed.** Stopping mid-stream could leave a corrupt tool call in history; the repair loop's fallback dropped the *last* row — the fresh user turn — making the question vanish and the model re-answer the previous one. Repair now removes never-completed tool parts at the root (instead of synthesizing schema-invalid calls) and, as a last resort, drops the newest non-user row, failing loudly rather than losing user input.
- **Chat: editing/regenerating a message no longer destroys it when the provider rejects the page screenshot.** The image fallback removed the row and then resent by its id — the resend threw "message not found" and the message was gone. Id-based resends now skip the rollback (the resend itself replaces the row).
- **Preview: text selection geometry now actually matches the rendered page.** pdf.js v6 positions text spans via CSS custom properties that need matching stylesheet rules; none were defined, so spans rendered at the app font size with no scaling/rotation. The viewer CSS contract is now ported (`--total-scale-factor` + span font-size/transform rules) — selection highlights align at every zoom.
- **Preview: retries after a failed PDF load/parse work again.** pdf.js *transfers* the byte buffer to its worker, detaching the cached copy — every second `getDocument` for the same file threw `DataCloneError`, defeating the stale-load retry loop. pdf.js now gets a copy, and a detached cache entry counts as a miss.
- **Chat: page-citation links no longer trigger on ordinary prose.** "step 5", "top 10", "MVP 2024", "webpage 5" all became bogus clickable page links; the pattern now requires a word boundary and a dot on p./pp. abbreviations.
- Chat: a transient 429/5xx on a web-search message no longer silently drops the search — the SDK's retry of that exact request keeps the injected plugin.
- Preview: the text-layer render path (newly reachable in production) guards its fit-width scale resolution and neighbor-page prefetch, surfacing/degrading instead of unhandled rejections; rapid page flips can no longer let a stale text-layer render wipe or interleave with the fresh page's spans (off-DOM staging + ownership token), and a teardown mid-render no longer leaks an uncancelled TextLayer.
- Documents: one malformed page no longer makes the whole PDF un-openable — Rust text extraction degrades that page to empty (vision indexing covers it) instead of failing the load.
- Agent: a page read that piggybacked on a background index task cancelled mid-flight (reindex/doc switch) no longer reports the page as blank — the read re-runs with its own signal.
- Chat: a stale send's late cleanup can no longer pop the *next* message's context (which hid all tools and answered "please open a PDF"); context rollback is now identity-based.
- Chat: the typewriter reveal no longer starves on fast streams — the pacing timer survives text growth instead of resetting on every delta (the live bubble used to render empty exactly when text arrived fastest).
- Chat: the "pages read" trail no longer overstates coverage — truncated range reads count only the pages the tool reported, cancelled/budget-refused reads don't count at all, and a malformed fractional range can't freeze rendering.
- Settings: a slow "Test connection" no longer snaps the panel back to the tested provider and discards the draft when you've switched providers mid-test.
- Chat: budget-refused tool outputs are kept verbatim in compacted history instead of becoming fabricated "0 hits"/"0 chars"; export-summary no longer feeds compaction placeholders to the model.
- Chat: exports strip leaked tool markup, include web-search sources, and represent image-only user turns instead of dropping them; a click on a linked image opens one URL, not two.
- Agent: a tool dispatched at the tail of an aborted run can no longer charge the next run's read budget (generation captured at dispatch); vision usage from indexing no longer inflates the footer's tokens-per-second.
- Documents: TIFF/BMP images are transcoded to PNG before vision/chat calls (providers reject those media types — indexing always failed); a cancelled page render is no longer JPEG-encoded and OCR'd; the 256 MiB read cap can no longer be bypassed via the asset-protocol fallback.
- Preview: per-page text content is cached once per page (not per zoom level) with an LRU bound; long agent runs no longer leak an abort listener per page read.
- Chat: the ⌘K palette's export commands are disabled mid-stream (matching the chat menu); re-arming the web toggle after a failed send respects a newer manual toggle.

## [3.5.11] - 2026-07-17

19-finding hardening pass from a full-repo review: agent cost rails, desktop text selection, chat-history resilience, and a prompt-injection exfiltration fix.

### Fixed

- **Preview: PDF text selection (and "Ask about this") now works in the desktop app.** The text layer was gated off in the Tauri runtime by a legacy v0.2-era condition, so selecting text — and the selection→ask affordance shipped in 3.5.6 — only worked in browser dev builds. The gate is removed; the raster/turbo-navigation guards remain.
- **Agent: `document_outline` and `search_in_document` now count against the run's read budget.** Previously both bypassed the 200k-char rail entirely — a 1,000-page PDF's outline alone produced a tool result larger than the whole budget, on the exact path the whole-document hint steers toward. Outline per-page stats are additionally capped at the first 200 pages (with a note pointing at search/read for the rest), and both tools return a compact `budgetExceeded` result instead of more bulk once the budget is spent.
- **Chat: corrupted chat history can no longer block a document from opening.** Persisted rows are normalized (malformed rows are skipped) and a history-load failure now degrades to an empty thread instead of failing the whole document open.
- **Security: assistant markdown no longer auto-loads remote images.** A prompt-injected document could make the model emit an image URL that exfiltrates document text on render. Remote images now render as a click-to-open link (local `asset:`/`data:` images still render); the CSP `img-src` is tightened to match.
- Chat: web search now triggers **one** OpenRouter search per opted-in message instead of injecting the plugin into every agent step (up to 30 billed searches per message), and the injection can no longer leak into unrelated requests such as connection tests.
- Chat: Retry/Regenerate now reuses the original message's web-search opt-in (and the 🌐 toggle re-arms if a web-enabled send fails) instead of silently retrying without it.
- Agent: "总结这个章节" / "分析这个表格" and similar section-scoped asks no longer trigger the whole-document reading directive — 这份/这个 now requires a document noun (文档/报告/论文/PDF/…).
- Agent: `maxResults` sent as a string by weak models is now repaired like the other numeric tool fields instead of failing the call.
- Preview: clicking a hallucinated/printed page citation ("page 57" in a 30-page PDF) now clamps to the document's page range, and a fit-width scale failure surfaces as a render error instead of a silent stuck canvas.
- Chat: a per-message "include current page" / web-search choice no longer leaks into the next document's Retry/Regenerate.
- Chat: a tool call cancelled mid-run is kept as `[cancelled]` in compacted history instead of being summarized into a fabricated hit/char count.
- Search: `truncated` is now exact (probes one hit past the cap), so "exactly N matches" no longer suggests more matches exist; degenerate over-long queries are bounded instead of inflating every snippet.
- Search: the live progress line now reports distinct matching pages instead of calling every match a page.
- Agent: `document_outline` no longer attempts a pdf.js parse of image documents on every call.
- Agent: a tool still in flight from an aborted run can no longer consume the next run's read budget.

### Changed

- Chat: agent progress lines ("Reading page 5…", "Searching document…") are now localized instead of always English.
- Agent: the whole-document hint now tells the model to stop reading and synthesize when the budget is exhausted, instead of pointing it at an infinite `truncated=true` loop.

## [3.5.10] - 2026-07-12

### Added

- Agent: `document_outline` now includes the PDF's native **section/bookmark tree** (title → page) when present, so the assistant can jump to a section ("summarize chapter 3") instead of scanning per-page previews.
- Chat: **opt-in web search** — on OpenRouter, a 🌐 toggle in the composer lets the model search the web for the next message (using OpenRouter's native search, citations shown as Sources). Off by default and per-message, not always-on — this is the correct-shaped return of the feature pulled in 3.5.1.

### Changed

- Agent: on the last allowed step of a run, the model is now nudged to answer instead of making another tool call, so a long investigation that reaches the step ceiling still produces a synthesis instead of ending empty.
- Search: `search_in_document` accepts an optional `maxResults` (default 50, up to 200) and reports truncation (carried over from 3.5.9).

## [3.5.9] - 2026-07-12

### Changed

- Agent: removed anti-agent-native limits so the model, not a heuristic, decides how to work. The whole-document intent keyword regex no longer gates how much of the document the agent may read — step and cumulative-read budgets are now uniform and generous for every run (20–30 steps, 200k characters), with the read budget as the sole cost rail, so a broad question phrased outside the keyword set ("review every section", "what recurs across the paper") is no longer silently capped mid-document.
- Agent: softened the system prompt from a fixed "search first, then read" / "outline first, then read in chunks" script into goal-oriented guidance — the model picks tools freely.
- Agent: grounding is read-first, not knowledge-limited. The assistant reads before answering and cites pages for document facts, reads the relevant page(s) before concluding something isn't in the document ("search found nothing" ≠ absent), and reads the page you're viewing when a question likely refers to it — then explains, reasons, and synthesizes freely, adding background knowledge when it helps. (Corrects a v3.5.8-in-progress over-restriction that would have limited answers to the document's literal text.)
- Search: `search_in_document` now accepts an optional `maxResults` (default 50, up to 200) and reports truncation, so the model can pull more than a fixed 30 hits; the match snippet is wider (48 → 120 chars) so a single hit is often enough to answer a lookup and a table/figure cell reads as a real match.

## [3.5.7] - 2026-07-12

### Added

- Chat: assistant answers now show a **"Pages read"** trail — the pages the agent actually read this turn, as clickable chips that jump the preview. Makes the agent's grounding visible and navigable.

### Changed

- Agent: the system prompt now asks the model to cite a page whenever it states a document fact and to quote key passages verbatim rather than paraphrasing — improving citation coverage (and making more of them clickable).

## [3.5.6] - 2026-07-12

### Added

- Chat: **page citations in answers are now clickable** — "page 5", "pp. 12–14", "第 8 页" etc. jump the preview to that page, connecting the answer to the document.
- Preview: selecting text in a PDF shows an **"Ask about this"** button that drops the quote into the composer and opens the assistant.
- Chat: richer, document-aware starter prompts on the empty state (including "Summarize all N pages").
- Settings: a **"Get an API key ↗"** link next to the API-key field for OpenAI / DeepSeek / OpenRouter.

### Fixed

- Chat: the window-close chat flush handler no longer re-registers on every streamed chunk (removes IPC churn during replies and a brief window where a close could skip the flush).
- Chat: chat persistence is now write-serialized, so a rapid autosave + clear can't resurrect a just-cleared conversation.
- Thumbnails: switching from a long document to a much shorter one no longer briefly renders a blank/flickering thumbnail list.
- Chat: an edit-and-resend failure now shows the real provider error instead of the generic fallback.
- PDF: a single-page read on a very large (200+ page) document no longer extracts the whole document up front, bounding worst-case latency.

### Removed

- Chat: deleted the never-populated structured-citations footer component (dead since v3.0.0); inline clickable citations replace it.

## [3.5.5] - 2026-07-12

### Fixed

- Chat: after pressing Send there's now immediate feedback — the thinking indicator and a working **Stop** button appear during the send/capture phase, instead of the panel looking frozen until streaming begins. Stop now also aborts a send that hasn't started streaming yet.
- Chat: the assistant streaming tail renders inline markdown (bold, italic, code, links) live instead of briefly showing raw `**` / `` ` `` characters until the paragraph closes.
- Chat: copy failures (clipboard unavailable) now show a toast instead of silently doing nothing.
- Thumbnails: the sidebar scrolls to and reveals the current page when the page changes (navigation, search jump, follow-agent) or when the sidebar is opened on a far page, instead of staying parked at the top.
- Search: an empty result on a document that is still being indexed now says so ("still being indexed, results may be incomplete") instead of a bare "No matches".
- Progress: fixed a duplicated first progress line at the very start of a response.
- Agent: an explicit page read (agent tool / preview) now completes and caches its text even if a background reindex bumps the document generation mid-read, instead of returning empty and reading as "this page has no content".

### Changed

- Chat: when a document is open but AI isn't configured, the composer shows a "Configure AI" button (which opens Settings) instead of a Send button that silently reroutes; the ⋯ menu shows a tooltip explaining it's available once there are messages; and the error line gains Retry and Dismiss actions.
- Security (hardening): opening a document now authorizes only that file for the backend, never its whole parent directory. "Save as" flows still authorize the specific folder the user picks, so writes stay scoped to a just-chosen directory rather than every folder a document was ever opened from.

### Performance

- PDF: single-page extraction now populates the page cache, so reading pages one-by-one no longer reloads and re-parses the whole document each time.

## [3.5.4] - 2026-07-12

### Fixed

- Agent: "this page" / "本页" / "当前页" questions now reliably resolve to the page you're actually viewing. The current page **number** is always shared with the agent as cheap text context, decoupled from the "include current page" preference — previously that preference (off by default) gated the page number too, so by default the agent had no idea which page was on screen and would answer about an arbitrary page.

### Changed

- Settings: the "include current page" preference now governs only the optional page **screenshot** sent to multimodal models (relabeled accordingly). The page number is shared regardless, so page-reference questions work without enabling it.

## [3.5.3] - 2026-07-12

### Fixed

- Agent: search no longer silently misses un-indexed pages. `document_outline` now reports pages that have little or no extracted text (e.g. scanned pages beyond the vision-index cap) as a compact range, with a note that `search_in_document` can't match them and they should be read directly — so the agent stops concluding "not in the document" for content it simply hasn't indexed.

### Changed

- Agent: raised the default per-run step ceiling from 12 to 15 so broad questions that don't match the whole-document intent keywords (e.g. "what are the main themes?") have room to traverse several pages before answering. Whole-document runs still scale up to 30, and the cumulative read budget remains the real cost rail.

## [3.5.2] - 2026-07-12

### Fixed

- Agent: whole-document summaries no longer silently claim full coverage on large documents. The per-run read budget now scales for whole-document runs (120k → 200k characters), and when the budget is reached the model is told to state that its answer covers only the pages actually read — instead of implying it summarized the whole document.

### Changed

- Agent: tool calls from weaker OpenAI-compatible models are repaired in code instead of burning a step on a schema error — numeric arguments sent as strings (e.g. `{"page":"5"}`) are coerced, and an inverted `read_pdf_range` (start > end) is swapped rather than rejected.
- Agent: with no document loaded, no tools are exposed, so the model asks the user to open a PDF instead of attempting tool calls that would fail (progressive tool disclosure).
- Agent: added one autonomy hint to the system prompt — read adjacent pages or search again when a single page doesn't fully answer, rather than answering a document-spanning question from one page.

## [3.5.1] - 2026-07-08

### Removed

- OpenRouter web search (the always-on `web` plugin from 3.5.0) — it searched on **every** message with its own auto-derived query, so document questions were answered with irrelevant web sources. Pulled the always-on trigger and the settings toggle; citation rendering is retained (dormant) for a future per-message opt-in design.

## [3.5.0] - 2026-07-08

### Added

- Agent: optional web search on OpenRouter — enables OpenRouter's built-in `web` plugin (the model's own server-side search) via a per-provider toggle in AI Provider settings, off by default. Uses the model's native search rather than a bespoke tool, so it costs no tool-loop tokens.
- Chat: web-search citations render as a "Sources" list under the answer (the model's `url_citation` annotations, forwarded as source parts). Shows nothing when there are no citations.

### Changed

- Agent: sending no longer pre-blocks on the tool-capability heuristic — an unknown model is allowed to try and surface the real provider error instead of being rejected up front; the capability warning still shows in settings.
- Agent: whole-document runs scale their step budget with page count (bounded at 30) instead of a flat 12, so a large document isn't cut off mid-read.
- Agent: trimmed the per-message view/whole-document instruction blocks to lean hints — less context bloat and less rigid scripting of the model, keeping only the essential directives.

## [3.4.3] - 2026-07-07

### Fixed

- PDF cache: capture the freshness stamp before parsing and key it on `(mtime, size)`, so a file rewritten during a slow parse (or within the same mtime tick) is re-parsed instead of served stale content forever
- Security: `write_text_file` rejects a symlink leaf outright and re-validates immediately before writing — closes a dangling-symlink escape (`Path::exists()` follows symlinks and misses dangling ones) and shrinks the check→write TOCTOU window
- Settings: language changes go through the locked `patchPreferences`, so a concurrent preference toggle can no longer be reverted by a stale read snapshot
- Settings drawer: the Escape-layer registration depends only on `open`, so an unrelated autosave tick can't shove the drawer above a higher overlay and mis-route Escape
- Confirm dialog: the mount effect runs once, so a parent re-render no longer steals focus back to the initial button
- Chat: Regenerate reads the current viewing page from a ref, so navigating the preview before regenerating uses the page you're actually on
- Usage: index-token accounting is attributed only to agent tool page-reads; background sweeps, on-view prefetch, and the connection probe no longer land on an unrelated chat message
- Toast: auto-dismiss timers are tracked and cancelled on manual dismiss
- Resize: an in-progress width drag is persisted if the handle unmounts mid-drag

## [3.4.2] - 2026-07-07

### Fixed

- Chat: reasoning-only assistant messages (e.g. a stream stopped before the answer) now promote their reasoning as the visible answer instead of rendering an empty collapsed block (`hasAnswerText` no longer counts reasoning parts)
- Settings: a transient store I/O failure during startup key migration no longer poisons the memoized promise for the whole session (reset-on-reject so reads retry) — previously it could wedge the settings UI on the loading skeleton
- Agent: the meta-tool loop guard now stops only on a genuine spin (the same outline/search call repeated), so distinct refined searches after a read are no longer truncated as a "loop"
- Streaming: a user abort mid-stream can no longer surface as an unhandled rejection when closing the progress-injection stream

## [3.4.1] - 2026-07-07

### Fixed

- Vision index: cap encoded page long-edge at `maxEdge` independent of display DPR — retina renders no longer upload ~2x the intended pixels/tokens (`visionRenderScale`)
- Chat history: tool-output compaction is now idempotent — re-pruning an already-compacted output no longer overwrites the original char/hit count with the summary's own length
- Secrets: keychain get/set/delete run off the main thread (`spawn_blocking`) so an OS prompt or Secret Service round-trip can't freeze the window
- Index events: `clearPageIndexState`/`clearDocumentIndexState` no longer re-insert an `idle` entry, so the per-page state map actually shrinks instead of growing across the session
- Session: guard the window-close listener registration against a rapid document switch tearing the effect down before it resolves (no orphaned close handlers)
- PDF bytes cache: refresh recency on cache hit so the LRU evicts least-recently-used, not least-recently-inserted
- Document search: trap focus within the search dialog like the other overlays
- Agent: meta-tool-only loop guard now fires on a recent all-outline/search window even if a read happened earlier in the run, instead of being disabled for the rest of the turn by a single early read
- Theme: OS light/dark changes in "system" mode now re-render `useTheme().resolved`, not only the `<html>` attribute

### Removed

- Dead code: unused `documentTools` export, unused `renderPageToPngBytes`, and the phantom `list_documents` activity label (+ its orphaned i18n key)

## [3.4.0] - 2026-07-06

### Fixed

- Agent: OpenRouter unknown models use tool-capability heuristics instead of hard reject (M8)
- Agent: stop meta-tool-only loops (outline/search without reads) via existing loop guards (M7)
- Settings: clear false "Unsaved" when edits match last saved snapshot (L1)
- Session: wait for stream idle before flush on window close; restore allowed paths on startup
- Markdown: strip react-markdown `node` prop from safe link/image renderers (L4)
- Connection status: fall back to `DEFAULT_SETTINGS.provider` when settings load fails (L6)
- Preview: clamp corrupted zoom values from localStorage (L13)
- Preview: remove dead `need_vision` index failure branch

### Changed

- Export chat: command palette uses session export; unified `{basename}-chat.md` naming (L5)
- Toast: reindex message explains 50-page vision limit

## [3.3.0] - 2026-07-06

### Security

- Asset protocol: remove blanket `$HOME/**` scope; allow only files registered via `register_allowed_path` (runtime `asset_protocol_scope.allow_file`)
- PDF: catch panics from `pdf_extract` in blocking workers; release profile uses `panic = "unwind"` so a malformed PDF no longer aborts the whole app (H6)

### Changed

- Agent: per-send view context flows through `runtimeContext` (transport consumes queue → `prepareCall` reads `messageContext`) instead of a second consume in `prepareCall`

## [3.2.0] - 2026-07-06

### Fixed

- Index queue: generation-aware cancel/restart; vision fetch aborts with queue signal; stale inflight no longer blocks reindex (H4/M4)
- Reindex: only clears page text for pages about to be vision-rescanned (max 50), preserving native text on other pages (H3)
- Images: multimodal chat sends `data:` URLs instead of local `asset://` paths (M2)
- Vision render: cap page JPEG/PNG scale to `maxEdge` (1568px) (M6)
- Session: read latest messages from ref on doc switch; flush chat on window close (M3)
- Theme: shared `ThemeProvider` so command palette and settings stay in sync (M9)

## [3.1.1] - 2026-07-06

### Fixed

- Agent: align prompts, prune list, and UI labels with actual tool names (`document_outline`); whole-document flow no longer calls removed tools
- Agent: `document_outline` outputs are compacted in chat history (token budget restored)
- Settings: "Discard & close" no longer persists abandoned edits on drawer unmount
- Index: cancelled vision scans emit `idle` instead of `failed`
- Chat persist: retry `Store.load` after a failed open instead of caching a rejected promise

### Changed

- Docs: README/CONTRIBUTING/SECURITY updated for v3 architecture (no Tesseract; correct transport and chat filename)

## [3.1.0] - 2026-07-06

### Changed

- Architecture slim (S1–S5): delete unused agent compaction/rerank/citations modules; clean OCR strings and dead CSS; `useWorkbenchOverlays` + `RecentFilesList`; extract `agent-stream-idle`

### Removed

- Dead v2 agent code: `agent-context-compaction`, `search-rerank`, `citations` parser, `model-routing`, `agent-run-plan`, `agent-activity-line`, `messages-signature`

## [3.0.3] - 2026-07-06

### Added

- Image documents restored: PNG, JPG, WebP, TIFF, BMP, GIF open with vision indexing and multimodal chat

### Fixed

- Session: transactional doc switch — defer cache commit until load + chat hydrate succeed; no eviction on failure
- Session: `waitForStreamIdle` before saving chat on switch; same-path re-open is a no-op; block opens while loading
- UI: clear-chat confirm uses overlay lock; settings and library drawer are mutually exclusive
- Recent files: Welcome and drawer share `openableRecentFiles()` filter and opening disabled state
- Index: dedupe per-page vision work; images use `readAuthorizedFileBytes` for scan
- Prefs: rollback follow-agent toggle on persist failure
- Follow-agent: tracks last assistant turn, not only while streaming

### Removed

- Dead v2 code: `ThreadSelector`, `chat-doc-snapshot`

## [3.0.2] - 2026-07-06

### Added

- Recent files drawer: Rail library button opens full recent PDF list (open, remove, switch document)

## [3.0.1] - 2026-07-06

### Fixed

- Session: chat hydrate after `chatId` aligns; abort in-flight loads on doc switch; isolate `saveChat` errors
- Index: use `loadVisionSettings()` for scan pages; reindex via `docCache.invalidateIndexedPageText`
- UI: wire composer prefs, `editUserMessage`, export summary, command palette, follow-agent
- Preview/search: sync `document` from `docCache`; text layer + search update when index completes
- Settings: `onApiReady`, preferences revision for preview quality

## [3.0.0] - 2026-07-06

### Changed (breaking)

- **Greenfield v3 architecture**: single `SessionProvider` replaces `useAppShell` / multi-hook orchestration
- **One PDF at a time**: `MAX_CACHED_DOCS = 1`; transactional `switchDocument` with chat persist per file path
- **Single chat thread** per document (`chat/persist.ts`); removed multi-thread UI, library drawer, command palette
- **Vision-only indexing** via `document/index-queue.ts`; removed OCR/Tesseract (Rust + UI)
- **Keyword search only**; removed semantic embeddings and `semantic-index`
- **Agent tools simplified** to `document_outline`, `read_pdf_page` / `read_pdf_range`, `search_in_document`
- **No structured citations** (second LLM pass removed); legacy citation metadata still displays from v2 chats
- **PDF only** — image documents no longer supported in `load-document.ts`

### Fixed

- Chat: composer draft state wired in `App.tsx` (v3 regression blocked all input)

### Removed

- `vision-index`, `semantic-index`, `embeddings`, `structured-citations`, `chat-sessions`
- `useAppShell`, `useDocumentWorkspace`, `useChatPersistence`, `useLibraryState`, `useAgentWorkspace`
- `LibraryDrawer`, `DocumentLibrary`, Rust `ocr.rs` and Tesseract commands

## [0.2.46] - 2026-07-06

### Fixed

- Reindex: invalidate `docCache` page text + semantic index; `forceReindex` bypasses cache short-circuit
- Index: `clearPageIndexState` emits `idle` to subscribers; background index no longer binds agent abort
- Index: pool 429 falls through to OCR; PreviewPane retries only on timeout (not rate limit)
- Reindex: single entry via `reindexActiveDoc` (removed `indexRevision` double-sweep)
- Chat: doc-switch snapshot taken after `waitForStreamIdle`; load failure triggers rollback
- Agent: send `finally` generation guard; image-fallback rolls back context queue; `clearChat` aborts citations
- Agent: `prepareForAgentSend` guards after `await`; `ChatPanel` uses `agentBusy` for interaction lock
- PDF: render stale checks after each `await`; cancel in-flight paints on `clearPdfCache`; text layer on cache hit
- PDF: thumbnails/text export honour stale callbacks; `readAuthorizedFileBytes` for vision images
- Rust: `read_file_bytes` size cap (256 MiB), chunked read with cancel generation; Tesseract 120s timeout + kill

## [0.2.45] - 2026-07-06

### Fixed

- PDF: single `clearPdfCache` owner on doc switch (removed duplicate from `usePdfViewer`)
- PDF: stale `getPdfDocument` loads retry instead of returning destroyed pdf.js docs
- PDF: `cancel_file_read_cmd` + JS generation guard discards stale IPC byte reads
- Index: `indexSparsePages` runs after workspace sets new abort controller (not during load)
- Index: auth/rate-limit vision errors surface as `vision_failed`, not `insufficient_text`
- Index: `embedMany` honours abort between batches
- Preview: reindex on successful connection test; `indexRevision` clears failed pages
- Preview: retry + settings for `vision_failed`; exponential backoff for rate limits
- Agent: `agentGenRef` guards `onFinish`, `onMessagesRepaired`, citations use live `totalPages`
- Agent: `deleteSession` resets agent; `waitForStreamIdle` timeout forces `resetForDocumentSwitch`
- Agent: regenerate truncates trailing assistant; `historySettling` cleanup on prune skip
- Chat: clear chat clears agent error state
- Rollback: `abortDocumentSwitch` reconciles PDF cache via `clearPdfCache`

## [0.2.44] - 2026-07-06

### Fixed

- PDF: `getPdfDocument` load-generation guard — stale loads no longer destroy the active preview document
- PDF: LRU cap on `pdfBytesCache`; prefetch skips non-active paths
- Agent: block doc/thread switch during pre-stream send (`sendGen`, `isAgentBusy`, `abortPendingSend`)
- Agent: `chatId` change stops in-flight send; image-fallback restores view context on retry
- Agent: regenerate reuses original `includeViewingPage`; rollback by `messageId`
- Chat: `waitForStreamIdle` waits for pre-stream send; 10s settle timeout
- Chat: `clearChat` creates a fresh empty thread instead of loading another thread's history
- Chat: `persistSignature` unified in doc-switch dirty detection
- Transport: sync UI when `validateChatMessagesForSend` repairs history
- Index: `abortDocumentSwitch` resets background index controller for rollback
- Index: OCR/render paths honor `AbortSignal`; `embedMany` passes `abortSignal`
- Index: search indexes sparse pages before keyword pass; background sparse index on doc open
- Index: `mergePageTextsOnReload` keeps vision/OCR text when PDF page count shrinks
- Agent: `assertPageInBounds` rejects reads when `totalPages === 0`
- Preview: no auto-retry on permanent `vision_failed`; indexed badge requires usable text
- Settings: custom provider skips vision without scan model; Ollama unknown models assumed tool-capable
- Settings:「设为活跃」shows model validation error
- UI: sidebar「已连接」requires tool-capable agent; persistence errors i18n (zh-CN)

## [0.2.43] - 2026-07-05

### Fixed

- Agent: Regenerate reads `messagesRef` — no stale user message after thread switch
- Agent: stop agent immediately when opening a new document (`onBeforeLoad`)
- PDF: scoped cancel generations (`load` vs `agent`) — doc load no longer kills agent tool reads
- Agent: remove duplicate `clearAgentRunAbortSignal` on status ready (transport owns lifecycle)
- Citations: `resetForDocumentSwitch` aborts in-flight `streamObject`
- Index: `abortDocumentSwitch` aborts background vision controller
- Chat: `selectThread` reports errors; `persistSignature` unifies dirty detection
- Chat: tab-hide save failure surfaces toast

## [0.2.42] - 2026-07-05

### Fixed

- PDF (Rust): single-page `read_pdf_page` extracts one page only — no longer parses the entire document on cache miss
- PDF (Rust): cooperative cancellation via `cancel_pdf_extract_cmd` — Stop, doc switch, and superseded opens bail out between pages
- PDF: `getPdfPageCount` uses fast `pdf_page_count_cmd` instead of full text extraction
- Load: opening a document accepts `AbortSignal`; switching files aborts the previous Rust parse

## [0.2.41] - 2026-07-05

### Fixed

- Agent: keep abort signal wired until the UI stream finishes — Stop now cancels in-flight tools (PDF read, search, vision index)
- Chat: delete thread / clear chat / delete session wait for stream idle before mutating messages
- Citations: abort in-flight `streamObject` on new send or thread switch; reuse per-run settings snapshot
- Model: unknown Ollama/OpenRouter ids no longer assumed tool/vision-capable (indexing skips spurious vision attempts)

## [0.2.40] - 2026-07-05

### Fixed

- Chat: `validateChatMessagesForSend` repairs corrupt history (dangling tools, empty assistants) instead of blocking sends
- Agent: PDF page text extract honors AbortSignal — Stop returns immediately even if Rust IPC is still running
- Sessions: `saveActiveSession({ touchActive: false })` for background/doc-switch saves; explicit API prevents stealing active thread

### Added

- Tests: `validate-chat-messages`, `structured-citations`, `chat-persistence-flow`, transport abort lifecycle

## [0.2.39] - 2026-07-05

### Fixed

- Agent: honor Stop during PDF text extract and semantic search (abort checks + embed signal)
- Agent: snapshot settings per run so mid-run provider changes cannot swap models
- Agent: regenerate rebuilds page screenshot via `buildSendPayload` (same as edit/send)
- Agent: citation generation cancelled on new send; `citationsError` shown in footer
- Vision: block scan API when custom provider has no Base URL
- Model: unknown OpenRouter models no longer assumed tool-capable
- Runtime: default doc path only when exactly one document is loaded
- Chat: edit resend failures show inline error; autosave signature matches pruned disk shape
- Sessions: saving a background thread no longer steals `activeSessionId`
- Settings: prefer local API key mirror over keychain on every read
- Preferences: serialize read-modify-write with store lock

## [0.2.38] - 2026-07-05

### Fixed

- Chat: document switch no longer loses unsaved messages when `chatId` recreation clears in-memory state (per-doc snapshot cache)
- Chat: update `threadSessionId` before hydrating messages so thread/doc loads are not wiped
- Chat: wait for stream idle before doc/thread switch saves; quit flush fails closed after 5s timeout
- Chat: autosave works after delete-session / failed load while document stays open
- Agent: prune bulky tool outputs after error responses; clear abort signal in transport `finally`
- Preview: follow-agent ignores previous assistant tools while a new reply is in flight

## [0.2.37] - 2026-07-05

### Fixed

- Agent (OpenRouter): stop attaching page screenshots — AI SDK sends raw base64, which OpenRouter tries to fetch as a URL (`Failed to download image from iVBORw0…`)
- Chat: strip persisted user image parts on load/send for OpenRouter; text page context still injected

## [0.2.36] - 2026-07-05

### Fixed

- Agent: `sendMessage` failures are detected via `onError` (AI SDK does not throw) — image fallback, rollback, and regenerate error handling now work
- Preferences: “Include current page” no longer defaults to on before preferences load

## [0.2.35] - 2026-07-05

### Fixed

- Agent: OpenRouter page screenshots limited to verified routes (`openai/gpt-4o*`); Gemini/Claude no longer attach images (fixes false “scan model” errors and send failures)
- Agent: image-reject retry removes duplicate optimistic user row before resending text-only
- Agent: distinguish assistant vs scan image errors; auto-retry without screenshot when provider rejects images
- Chat: sanitize loaded sessions (drop `parts: []`) so corrupted history cannot block all sends
- Preferences: default “Include current page when asking” off — page context still injected as text

## [0.2.34] - 2026-07-05

### Fixed

- Chat: strip or reject messages with `parts: []` on load, persist, and send (fixes `validateUIMessages` "Message must contain at least one part" after stop/quit mid-stream)
- Chat: aborted assistant placeholders with no parts are removed on finish instead of being saved

## [0.2.33] - 2026-07-05

### Fixed

- Search: capped semantic embed merges vectors across rotations (full-doc coverage over rebuilds)
- Search: partial capped indexes no longer permanently disable semantic search after retry cap
- Search: opening a document no longer aborts its own in-flight embed build
- Chat: quit/hide while streaming stops the agent and flushes before close
- Chat: window stays open when flush fails on quit (no silent data loss)
- Chat: document-switch save failure reverts preview to the previous document
- Chat: `persist_cancelled` no longer surfaces as a user-facing error toast
- Chat: thread switch hydrates messages before updating `chatId`
- Chat: composer draft clears on thread switch
- Agent: structured citation extraction skips `reasoning` (provider compatibility)
- Agent: citation extraction ignores stale callbacks after thread/doc switch
- Agent: `read_pdf_range` rejects inverted ranges and out-of-range start pages
- Agent: force read tools before synthesis/meta-loop guards (search→read flow)
- Agent: detect `budgetExceeded` inside AI SDK JSON tool-result envelopes
- Agent: do not reset read offset when page text shrinks after re-index
- Agent: `read_pdf_range` reports `requestedEnd`, `actualEnd`, and `rangeClamped` when end exceeds document length
- Chat: `messagesDocPathRef` prevents cross-document autosave corruption
- Chat: abort document switch when pre-save fails; clear messages on load failure
- Chat: loading overlay during thread/doc switch; cancel edit mode on switch
- Chat: history prune scoped to `chatId` (no cross-thread truncation)
- Chat: Tauri `onCloseRequested` awaits flush before window destroy (replaces unreliable `beforeunload`)
- Preview: follow-agent skips loaded history when no live agent context
- Search: per-document semantic embed abort (switching docs no longer cancels other builds)
- Search: embed cap uses spread sampling + rotation so tail pages eventually get vectors
- Search: drop partial semantic index after embed retry cap (rebuild on next open)
- Agent: `isAgentMultimodalModel` — only known vision+tools models get page screenshots
- Agent: structured citation extraction records `citationsError` metadata on failure
- LLM: parse OpenRouter `metadata.raw` for actionable provider errors
- LLM: skip fast-model routing for unknown OpenRouter model ids (no invalid fallback)

## [0.2.32] - 2026-07-05

### Fixed

- Chat: `useChat({ id })` binds synchronously — thread switch no longer writes messages to stale chat instance
- Chat: delete session syncs `chatId` with persistence (`onActiveSessionIdChange`)
- Chat: document switch blocks autosave during transition; persist failure no longer leaves cross-doc corruption
- Chat: `chatLoading` gates composer during thread/doc switch (prevents send during load)
- Chat: `switchThread` returns resolved session id when requested thread is missing
- Settings: V1 migration and keychain migration preserve plaintext mirror when keychain write fails
- Settings: keychain preferred over stale disk mirror; reconcile no longer aborts all providers on one failure
- Settings: `useConnectionStatus` handles load failures instead of hanging unconfigured
- Agent: only attach page screenshot when assistant model supports vision (fixes OpenRouter “Provider returned error”)
- Agent: map generic provider errors to actionable guidance

## [0.2.31] - 2026-07-05

### Fixed

- Agent: Stop now cancels in-flight tool-time indexing (abort signal kept until stream ends)
- Indexing: semantic embed build capped with failure backoff; no infinite retry loops
- Indexing: closed documents abort background indexing via doc cache guards
- Chat: persist failure blocks thread/document switch; autosave epoch bumped on delete
- Chat: `visibilitychange` / `beforeunload` flush reduces message loss on crash
- Search: document search always clears loading state on error
- Settings: test connection triggers reindex when scan model changes
- Settings: plaintext API key fallback surfaces a security warning in AI provider settings
- Preview: transient index failures auto-retry after 4s

### Added

- Vercel AI SDK: `useChat({ id })` binds chat to document thread session
- Vercel AI SDK: `rerank()` on semantic search hits (fuse + rerank path)
- Vercel AI SDK: `streamObject` for streaming structured citations in message metadata
- Vercel AI SDK: `output-error` tool steps shown with failed state in chat UI
- Vercel AI SDK: `sendMessage({ messageId })` edit-and-resend for last user message
- Vercel AI SDK: multimodal `files` part when sending with viewing page attached
- Vercel AI SDK: provider metadata and final-step tool names in usage stats popover

## [0.2.30] - 2026-07-05

### Fixed

- Settings: `hasStoredKey` probes Keychain so Agent UI no longer misreports missing API keys
- Settings: keychain migration no longer writes plaintext keys when Keychain is available
- Settings: serialized store writes prevent concurrent settings corruption
- Settings: test connection runs before persisting profile (no save-on-failed-test)
- Settings: About page shows chi_sim Chinese OCR pack status
- Settings: General tab keeps preference defaults in local state (decoupled from active doc)
- Chat: unified `opGenRef` guards document/thread switches against stale loads
- Chat: autosave updates snapshot from outgoing messages; metadata in signature
- Chat: persist errors caught on switch/autosave; `newThread` generation guard
- Chat: thread selector UI (switch / new chat per document)
- Chat: document switch no longer clears messages before persistence loads
- Chat: agent abort signal cleared when stream ends
- Search: semantic index keeps dirty on abort/incomplete builds; live page cache in search
- Search: document search uses request generation + loading state
- Indexing: join inflight runs honor agent Stop abort; doc-close abort via cache check
- Indexing: `insufficient_text` only when both vision and OCR fail
- Indexing: page text upserts merge with `pickBetterPageText` (agent + cache)
- Preview: retry button on failed page index; PDF cache cleared only on path change
- Shell: API ready no longer triggers automatic full reindex
- Shell: AppRail connected when API key is configured (not gated on tool model)

## [0.2.29] - 2026-07-05

### Fixed

- Preview: stop infinite re-index loop on permanently failed pages (retry only on reindex)
- Chat: persist messages on document/thread switch even during streaming (sanitized + pruned)
- Chat: autosave binds session id at schedule time (no cross-thread corruption)
- Chat: stronger message signature for dirty detection; prune tool outputs on persist
- Agent: keep abort signal alive until stream ends so Stop cancels tool-time indexing
- Search: semantic index rebuilds when dirty after in-flight OCR; guard zombie writes on doc close
- Search: UI document search uses hybrid semantic + keyword (aligned with agent)
- Indexing: OCR render capped at 1568px edge like vision path
- Indexing: joined inflight index runs honor caller abort signals
- Settings: API keys only mirrored to disk when keychain unavailable
- Settings: no silent reset of user-selected chat-only agent models on restart
- Settings: close confirm when AI tab dirty on any settings tab
- Preview: sanitize index error details; i18n render failures
- Chat: regenerate gated on API key and tool support like send
- Merge: prefer substantially longer native extract over stale OCR on reopen
- Rust PDF cache: LRU touch on hit

## [0.2.28] - 2026-07-05

### Fixed

- Chat: stop streaming when switching threads or reloading the same document
- Chat: skip autosave of truncated replies while a stream is in progress
- Chat: update loaded snapshot after autosave to avoid redundant writes
- Indexing: reopen merge prefers cached vision/OCR text over Rust re-extract when both meet threshold
- Indexing: Stop aborts in-flight tool-time page indexing via shared abort signal
- Indexing: unified per-page inflight dedupe (no duplicate pool/single runs)
- Search: semantic index build uses single-flight lock (no concurrent double-build)
- Search: toast when semantic embedding hits the 50-page cap
- Reload: same-path reopen preserves index UI state instead of clearing badges
- Settings: custom provider with empty scan model no longer falls back to agent model (OCR-only)

## [0.2.27] - 2026-07-05

### Fixed

- Agent: PDF extract path now requires ≥20 chars before returning (aligned with vision index threshold)
- Indexing: reopening the same file preserves vision/OCR text instead of wiping the cache
- Search: semantic index rebuilds correctly after background indexing and document reload
- Chat: unsaved messages are persisted before same-path document reload
- Indexing: separate in-flight dedupe for preview vs bulk sweep (429 halt works correctly)
- Preview: re-index when status is `done` but page text is still too short
- Settings: block provider switch / set active when save fails
- Settings: preserve explicit DeepSeek scan model distinct from agent model

### Changed

- Settings: custom provider gets a dedicated scan model field
- Indexing: cap toast reports successful pages; partial-failure toast when some pages fail
- Doc cache: `remove()` also clears per-page index state

## [0.2.26] - 2026-07-05

### Fixed

- Indexing: clear stuck “Indexing…” badge on document switch or abort
- Indexing: dedupe concurrent per-page index runs; cancel background index on doc switch
- Indexing: custom OpenRouter/Ollama scan model IDs are no longer silently replaced at runtime
- Indexing: fall back to local OCR after vision rate-limit (429), not only on other errors
- Indexing: retry when index state is `done` but cached text is still too short
- Agent: `read_pdf_page` waits for sufficient indexed text (≥20 chars), same as background index
- Agent: stream setup errors propagate correctly (no masked `undefined.stream` TypeError)
- Settings: persist unsaved edits before switching AI provider tab
- Settings: custom assistant and scan model IDs allowed; test connection probes scan model for all providers

### Changed

- Settings: optional scan model input when provider has no scan presets (e.g. DeepSeek)
- Indexing: toast when background sweep hits the 50-page cap
- Vision API: restore index token usage tracking; faster JPEG data-URL encoding
- Doc cache: evicting a document also clears its index state

## [0.2.25] - 2026-07-05

### Fixed

- Indexing: send scan images as `data:image/jpeg;base64,...` URLs (fixes OpenRouter “Invalid URL format: /9j/…”)

## [0.2.24] - 2026-07-05

### Fixed

- Indexing: migrate away from unreliable `google/gemma-4-31b-it:free` scan preset; test scan model on “Test connection”
- Indexing: surface API error details in preview badge when vision extraction fails

### Changed

- OpenRouter scan presets: remove Gemma 4 free tier; keep Gemini Flash Lite, Qwen3-VL, Gemma 3

## [0.2.23] - 2026-07-05

### Fixed

- Indexing: retry after failure when scan model changes; reindex active doc on scan model save
- Indexing: show “check API key and scan model” when vision API fails (not misleading Tesseract hint)
- Indexing: use `image` content type for vision API; fall back to default scan model when stored id is not vision-capable

## [0.2.22] - 2026-07-05

### Fixed

- Settings: scan model always shows preset dropdown (custom input only after choosing “Custom model…”)
- Settings: migrate legacy shared agent/scan model id to default scan preset on load

### Changed

- Settings: reorganize AI provider into Connection / Models / Advanced sections
- Settings: rename “Indexing model (vision)” → “Scan model”; add field hints for assistant vs scan
- Settings: show Extended thinking only for DeepSeek-capable assistant models; auto-clear when unsupported
- Settings: simplify provider grid (remove badge clutter; dot marks provider in use)

## [0.2.21] - 2026-07-05

### Changed

- Settings: simplify AI provider presets to flat assistant + scan model lists (OpenRouter 2+4 models)
- OpenRouter scan default → `google/gemini-2.5-flash-lite`; add Gemma/Qwen3-VL free and budget options
- Remove outdated OpenRouter presets (72B VL, Claude, Chat-only DeepSeek routes)

## [0.2.20] - 2026-07-04

### Fixed

- UI: move agent progress inline below the current turn (inside the assistant bubble / pending reply), not fixed at panel top
- Streaming: client-side segment reveal during live answers so text animates even when the provider batches one large delta

## [0.2.19] - 2026-07-04

### Fixed

- Agent: wire targeted factual queries to a real 6-step cap (`stopWhen` + `prepareStep`) instead of display-only
- UI: show step progress from step 1 with elapsed time at 0s; keep progress bar visible during reasoning-only phases
- Streaming: replay agent progress emitted before the UI stream subscribes (search-hit preview no longer dropped)

## [0.2.18] - 2026-07-04

### Changed

- Streaming UX: CJK-friendly `Intl.Segmenter` chunking without artificial delay; plain-text tail while live, full markdown when done
- UI: single unified progress bar with step index, elapsed time, and search-hit preview; tool fold collapses when idle
- Agent: targeted factual queries cap at 6 steps; synthesize immediately after read/search tools; brief status sentences in system prompt
- UI: lower substantial-text threshold (8 chars, includes reasoning); reasoning expanded during live stream; settling transition after history prune

## [0.2.17] - 2026-07-04

### Fixed

- Agent: `compactStaleToolResults` now preserves `ToolResultOutput` schema when truncating tool results, fixing `Invalid prompt: The messages do not match the ModelMessage[] schema` on multi-step runs

## [0.2.16] - 2026-07-04

### Fixed

- UI: strip spaced-pipe DSML tool markup (`< | | DSML | | invoke …>`) leaked as plain text by some providers
- Agent: force synthesis when a step’s answer text is DSML-only (tools ran but no user-visible reply)

### Changed

- Assistant footer: remove inline usage summary and per-step breakdown; full stats remain in the usage popover only

## [0.2.15] - 2026-07-04

### Fixed

- Save/export: saving to a new file name no longer fails (`write_text_file` canonicalized a not-yet-existing target)
- Settings: editing an existing API key value is now persisted (dedup no longer collapses every key to a constant); explicitly-cleared keys are not resurrected when the keychain becomes available
- Storage: `recent-files` and `allowed-paths` serialize read-modify-write, preventing dropped entries under concurrent startup restore and user actions
- Semantic search: gate embeddings on provider capability instead of silently degrading to keyword; invalidate the index when OCR/vision text lands so scanned pages become searchable; bounded-batch embedding with per-batch failure isolation, page cap, 429 backoff, and abort; rebuild on embedding model/dimension drift
- Search ranking: fuse keyword + semantic results (Reciprocal Rank Fusion) instead of ranking purely by lexical term count
- Agent usage: per-step token counts are no longer double-counted (single-step replies showed "2 steps" and ~2× tokens)
- Agent: aggressive context compaction no longer forces synthesis on the same step it prunes; fast-model routing only applies to intermediate steps so the final answer uses the configured model; the final step is reserved for synthesis so a run cannot end without an answer
- PDF preview: thumbnails no longer stay permanently blank after a page turn cancels them; quality toggle keeps the loaded document instead of re-reading the whole file
- Citations: hallucinated pages beyond the document length are dropped; inverted ranges normalized

### Changed

- `read_file_bytes` returns raw bytes over IPC instead of a JSON number array (faster, less memory for large PDFs)
- Rust PDF text cache releases its lock during extraction and is bounded to 12 documents
- Vite build target set to `safari15` to match the WKWebView runtime baseline
- Usage-stats popover is keyboard/Escape dismissable; a single streaming status indicator is shown while awaiting the first reply

## [0.2.14] - 2026-07-04

### Fixed

- Agent: stop meta-tool loops (`list_documents` / `get_document_index` / `search_in_document` without reading pages)
- UI: strip DSML tool-call markup leaked as plain text by some providers (e.g. DeepSeek)

### Changed

- Agent: force `read_pdf_*` after search; block repeat list/index calls; cap steps at 14
- Agent: lower aggressive compaction threshold (20k cumulative step input tokens)

## [0.2.13] - 2026-07-04

### Fixed

- Agent: fix streaming status disappearing on follow-up questions (`lastAssistant` pointed at the previous turn)
- Agent: continuous progress stream pump; placeholder bubble while awaiting first assistant chunk
- Provider: omit `reasoning` when thinking is off (fixes `reasoning_effort: unknown variant none` on switch)

### Changed

- Agent: AI SDK `prepareStep` compaction — tiered `pruneMessages` by tool type, usage-driven aggressive mode, synthesis step disables tools
- Agent: read tool default max chars 8k → 6k; compact search/index outputs in stale steps
- Usage: inline token summary on assistant footer; per-step breakdown expands when multi-step; live updates on `finish-step`

## [0.2.12] - 2026-07-04

### Fixed

- Agent: keep status visible during tool/reasoning phases; show "generating answer" between tools and final reply
- Streaming: reasoning block auto-expands while live; markdown stream caret during answer generation
- Tool steps stay expanded until the assistant message finishes

### Changed

- Agent: aggressive `prepareStep` pruning and stale read-tool compaction to lower multi-step input tokens
- Read tools default max chars reduced from 12k to 8k per call
- Usage stats label clarifies total input includes all agent steps; splits agent vs index when relevant
- Assistant footer actions use ghost icon buttons aligned with v3 message styling

## [0.2.11] - 2026-07-04

### Added

- Assistant message footer: copy, regenerate, and usage stats popover (input/output tokens, TTFT, speed, index vs chat split)
- Agent: `smoothStream` word chunking, structured citations via `generateObject`, and live tool-progress data parts
- Search: hybrid keyword + semantic retrieval with embedding index and lexical `rerank` pass
- Agent loop: `runtimeContext` default doc path, `prepareStep` fast-model routing, and `pruneMessages` for long contexts
- Export summary: `streamObject` structured Markdown export with streaming generation
- Debug: per-step token usage in stats popover (`onStepEnd` metadata)
- Tests: `ai/test` mocks for transport metadata, rerank, and export summary

### Changed

- Thinking/reasoning: top-level AI SDK `reasoning` parameter replaces custom fetch body injection (OpenRouter headers only)

## [0.2.10] - 2026-07-04

### Fixed

- Agent: prevent overlapping sends during settings load; rollback view context on send failure; restore composer draft on errors
- Settings: vision model restores correctly when switching providers; vision-only edits persist via debounced save
- Settings: explicitly cleared API keys are not re-imported from Keychain on migration retry
- PDF preview: cancelled renders are no longer cached as valid frames
- Indexing: clear stale index state on document reopen/reindex; require MIN_INDEX_CHARS before marking done; honor abort before OCR
- Path restore: prune missing paths from recents (no repeated startup toasts); register `/` parent for root-level files
- Security: `write_text_file` canonicalizes target path and rejects symlink escapes
- Streaming markdown: fence-aware paragraph split; tail renders markdown during live stream
- MessageContent: stronger parts signature and live prop memo; unique tool detail keys
- Follow agent: sync to the latest read tool page; re-scan when re-enabled
- docCache: evict oldest documents when cache exceeds 12 entries

## [0.2.9] - 2026-07-04

### Fixed

- Dock / bundle icon: brand dark background with accent stacked pages (matches in-app LogoMark colors)
- Logo geometry and palette centralized in `logo-mark-assets.json`; `app-icon.svg` generated from it
- Saved file paths that fail to restore on launch are pruned and surfaced via toast
- Streaming assistant replies: completed paragraphs are parsed once; only the tail re-renders during stream
- `verify-bundle-version` uses filesystem lookup instead of shell glob

### Changed

- `beforeBuildCommand` runs `icons:generate` so bundle icons stay in sync with logo assets
- `icons:generate` now regenerates `app-icon.svg` before rasterizing platform icons

## [0.2.8] - 2026-07-04

### Fixed

- About screen version now reads the macOS bundle version at runtime (matches Finder / Get Info)
- Release builds verify `Info.plist` `CFBundleShortVersionString` matches `VERSION`

### Changed

- Dock / app bundle icons regenerated to match in-app LogoMark (stacked pages + green dot, no black background)
- Tauri `version` reads from `package.json`; `beforeBuildCommand` runs `version:sync` before each build
- Added `npm run icons:generate` and `npm run verify:bundle-version` scripts

## [0.2.7] - 2026-07-04

### Fixed

- Agent tool steps: aggregate searches/tools across `reasoning` and `step-start` boundaries while preserving intro text before the tool block
- Agent streaming: yield to WebKit between tool steps; live message re-renders on part updates without full memo bypass
- API key migration: only mark Keychain migration complete when reads succeed; retry on next launch if access was denied
- Provider switch / autosave: stop rewriting Keychain when the API key did not change
- File access after restart: persist allowed paths (and parent directories) across launches; restore on startup with recent files
- Opening a document fails fast when path registration fails instead of a late opaque error
- Chat progress bar no longer overlaps when the assistant is streaming `reasoning` before text

### Changed

- File picker uses scoped access mode on macOS for better document permission handling

## [0.2.6] - 2026-07-04

### Fixed

- Agent chat stuck on「已调用工具」with no output until the end: group tool steps across agent `step-start` boundaries; show live in-progress labels and a persistent progress bar
- Agent send no longer hangs silently when API key is missing; validate key before dispatch
- API key re-entry after reinstall or provider switch: always mirror keys to local settings; read local copy first to avoid repeated macOS Keychain prompts
- Trackpad page turns on tall pages: scroll within the page before flipping at top/bottom edge

### Changed

- Tool progress during streaming: aggregate completed steps and show current action (e.g.「已搜索 2 次 · 正在搜索文档…」)
- Final answer text streams incrementally once generation starts
- `connectionVerified` no longer treated as having a stored API key when the key is actually missing

## [0.2.5] - 2026-07-04

### Fixed

- Agent chat: tool-only replies no longer show only「已调用工具」— defer history prune until stream flush; surface reasoning when no text answer
- Trackpad PDF page turns: flip on threshold instead of waiting for gesture end; faster cooldowns and instant performance rendering during swipe

### Changed

- Agent tool steps aggregated into a collapsible summary (e.g.「已搜索 6 次 · 已调用工具 1 次」) instead of stacking many chips
- Touchpad flips skip page-turn animation; keyboard navigation keeps it
- PDF preview checks page cache before async fit-width scale resolution

## [0.2.4] - 2026-07-04

### Fixed

- PDF open/preview crash in Tauri WebView (`undefined is not a function`): restore Rust text extraction on open; pdf.js used for canvas render only
- pdf.js cMap / standard font assets copied at build time; runtime URLs resolved against webview origin
- `read_file_bytes` returns `Vec<u8>` for reliable IPC byte loading
- Chat messages without `parts` normalized on load; guards against iterator errors in agent sync and rendering
- `Promise.withResolvers` polyfill for pdf.js on older WebKit builds

### Changed

- Agent page reads use Rust `extract_pdf_text_cmd` instead of pdf.js text layer
- Text selection layer disabled in Tauri desktop (preview canvas only)
- Preview error banner shows the underlying message for easier diagnosis

## [0.2.3] - 2026-07-04

### Fixed

- PDF index badge false failures: wait for pdf.js text extraction, sync docCache to UI, recover from stale failed state
- Agent 404 misreported as “model/endpoint not found” when OpenRouter lacks tool-use routes; correct error ordering
- OpenRouter VL models no longer used as agent model; auto-migrate to split agent + vision models
- Startup keychain password prompt: defer API key read until settings/agent need it
- Logo: Dock / app bundle icons regenerated to match in-app document mark (stacked pages + green dot)

### Changed

- Settings: separate **Agent model** and **Indexing model (vision)**; test connection probes tool calling
- Vision indexing uses dedicated vision model settings

## [0.2.2] - 2026-07-04

### Added

- Lazy-loaded preview and chat panels; thumbnail sidebar windowing; pdf.js lazy loader with bundled cMaps
- Byte-budget PDF page cache; quality-aware cache lookup (fixes navBurst crisp miss); render-task cancellation
- Asset-protocol PDF byte loading with IPC fallback; `renderPageToJpegBytes` for vision indexing
- `findLastMessage` helper; unit tests for message search utilities

### Changed

- PDF text extraction unified on pdf.js (no blocking Rust extract on open; agent tools use frontend extract)
- Streaming throttle 50→100 ms; skip debounced chat save while streaming; memoized hot-path components
- Rust commands async via `spawn_blocking`; OCR stdin pipeline with PNG fallback; release profile LTO/strip
- Vite manual chunks, chrome110 target, drop console in production; `image` crate slimmed features

### Fixed

- Text layer always mounted with visibility toggle; resize observer debounced/quantized
- Preview render effect deps narrowed; stale render guard; thumbnails routed through render queue

## [0.2.1] - 2026-07-04

### Security

- Backend path allowlist: file commands (read / extract / OCR / write) reject any path not authorized via `register_allowed_path`; the frontend registers document and save paths
- Agent tools validate paths against loaded documents, blocking prompt-injection reads of arbitrary local files; document filename sanitized before entering the system prompt
- Enabled a real Content-Security-Policy (`script-src 'self'`) and narrowed the asset protocol scope from `**` to `$HOME/**`
- LLM-emitted Markdown links open via the opener plugin with a scheme allowlist instead of navigating the webview; remote images constrained
- Rewrote the secret scan (git-tracked files, match-first, hyphenated key formats); keychain provider names validated

### Fixed

- API keys: keychain JSON fallback is read back and preserved across saves (fixes silent key loss without a working keychain); custom provider with an empty base URL no longer sends the key to `api.openai.com`
- PDF viewer: render queue settles on cache clear (no hung viewer), pdf.js documents are destroyed, LRU page cache, corrected `devicePixelRatio` scaling
- Document load race, drag-drop listener leak, and StrictMode double-indexing fixed; vision indexing runs in a bounded pool with abort-on-switch, timeout, 429 backoff, and no re-billing of indexed pages
- Agent: `read_pdf_range` continues over-long pages via an offset; step and character budget added; dangling tool parts stripped on save/send to preserve tool pairing
- Chat-session store mutations serialized with corrupt-store guards; `page-intent` parses Chinese / full-width numerals and ranges; Unicode-safe search and slicing
- Accessibility: IME composition guard on Enter; keyboard-operable menus, tabs, command palette, and resize handle; focus-trap visibility fix; stacked-overlay Escape handling
- Light-theme contrast, consolidated tokens, z-index scale; confirmation before deleting library sessions; composer draft restored on send failure
- i18n plural / singular keys aligned between English and 简体中文

### Changed

- `package-lock.json` / `Cargo.lock` version kept in sync and covered by the CI drift check; release workflow fails on missing artifacts or tag/version mismatch; CI now compiles the Rust backend
- Documentation corrections (README / RELEASE / SECURITY); added `license` fields

## [0.2.0] - 2026-07-04

### Added

- Redesigned v3 UI: app rail, library drawer, welcome view, settings tabs
- macOS Keychain storage for API keys (`keyring` + Tauri commands)
- Per-provider LLM profiles (LlmStoreV2) with preview / set-active flow
- Chat session persistence per document with stable document switching
- Vision indexing for sparse PDF pages and images
- i18n: English and 简体中文
- Model capability hints (vision, tool calling) in settings
- OpenRouter tool-use validation and model migration
- Vitest unit tests for settings and chat sessions
- Pre-release secret scan (`npm run check:secrets`)
- Version sync script (`VERSION` → package.json / Tauri / Cargo)
- macOS DMG bundle configuration and GitHub release workflow

### Changed

- OpenRouter default model → `openai/gpt-4o-mini` (tool-capable)
- Settings auto-save with debounced persistence
- Improved agent error messages (Chinese + English)

### Security

- API keys no longer intended for plaintext storage in `settings.json`
- Redacted settings snapshots in debounced save comparisons
- Agent errors not logged to console in production builds

## [0.1.0] - 2026-07-03

Initial public release with PDF preview, OCR, streaming document agent, and multi-provider LLM support.

[Unreleased]: https://github.com/hxddh/pagewise/compare/v0.2.25...HEAD
[0.2.25]: https://github.com/hxddh/pagewise/compare/v0.2.24...v0.2.25
[0.2.24]: https://github.com/hxddh/pagewise/compare/v0.2.23...v0.2.24
[0.2.23]: https://github.com/hxddh/pagewise/compare/v0.2.22...v0.2.23
[0.2.22]: https://github.com/hxddh/pagewise/compare/v0.2.21...v0.2.22
[0.2.21]: https://github.com/hxddh/pagewise/compare/v0.2.20...v0.2.21
[0.2.20]: https://github.com/hxddh/pagewise/compare/v0.2.19...v0.2.20
[0.2.19]: https://github.com/hxddh/pagewise/compare/v0.2.18...v0.2.19
[0.2.18]: https://github.com/hxddh/pagewise/compare/v0.2.17...v0.2.18
[0.2.17]: https://github.com/hxddh/pagewise/compare/v0.2.16...v0.2.17
[0.2.16]: https://github.com/hxddh/pagewise/compare/v0.2.15...v0.2.16
[0.2.15]: https://github.com/hxddh/pagewise/compare/v0.2.14...v0.2.15
[0.2.14]: https://github.com/hxddh/pagewise/compare/v0.2.13...v0.2.14
[0.2.13]: https://github.com/hxddh/pagewise/compare/v0.2.12...v0.2.13
[0.2.12]: https://github.com/hxddh/pagewise/compare/v0.2.11...v0.2.12
[0.2.11]: https://github.com/hxddh/pagewise/compare/v0.2.10...v0.2.11
[0.2.10]: https://github.com/hxddh/pagewise/compare/v0.2.9...v0.2.10
[0.2.9]: https://github.com/hxddh/pagewise/compare/v0.2.8...v0.2.9
[0.2.8]: https://github.com/hxddh/pagewise/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/hxddh/pagewise/compare/v0.2.6...v0.2.7
[0.2.1]: https://github.com/hxddh/pagewise/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/hxddh/pagewise/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/hxddh/pagewise/releases/tag/v0.1.0
