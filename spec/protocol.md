# Decision protocol

Part of [spec 1.0](README.md). What a response means and when a reader accepts it, how a brief is answered once or withdrawn, and what a client does with a brief of a newer spec version. The shapes these rules apply to are in [Brief format](format.md), and the records that carry them in [Wire format](wire.md).

## Answering a brief

- A point's answer is an option id, a note, or both, unless the point is left to the overall note (below).
- **A point left to the overall note** is one whose answer chooses no option (`option: null` on a `one` point, `options: []` on a `many` point, and so always on a point with no options) and has an empty note (`""`). It is valid only when the response's own `note` is not empty, which then answers for it. Any number of a response's points may be left to the overall note, from one to all of them, and the others are answered as the rest of these rules say. With an empty overall note, no point may be left: choosing no option needs the point's own note.
- Where a note is needed, the app sends the answer only when the note [says something](format.md#text): it holds at least one scalar that is not white space. It sends a point left to the overall note only when the overall note says something. A reader asks of a needed note, and of the overall note a left point needs, only that it is not empty (`""`), since an answer the app has sealed can't be sent again ([Writing and reading](format.md#writing-and-reading)).
- An option with `requiresNote: true` only means something with words, such as "Approve with changes": a response that chooses it (alone, or among several on a `many` point) needs a note on that point, or it is invalid, whatever the overall note says: a point that chooses an option is never left to the overall note. It is a property of the option, not a kind of point: a free-text point's note is required already, unless the point is left to the overall note.
- A note may have white space at its ends: the app trims a note before sealing, and a reader never refuses one for it. Its length is counted as it was sealed, white space included ([Writing and reading](format.md#writing-and-reading)).

## Reading a response

- The answer's `note` is not empty (`""`) when any option it chooses has `requiresNote: true`.
- An answer that chooses no option (`option` is `null`, or `options` is empty) and whose `note` is empty is a point [left to the overall note](#answering-a-brief), and is accepted only when the response's `note` is not empty. Any number of a response's answers may be so.

That is all a reader asks of a note an answer needs, and of the overall note a left point needs: one of nothing but white space, such as U+0020 or U+FEFF alone, is accepted. A note's length is counted as it was sealed, white space at its ends included: 2,000 scalars is valid and 2,001 is invalid, whatever they are. A note is never refused for white space at its ends. Only the app, as it writes, trims a note and asks that a needed one, and the overall note a left point needs, [says something](format.md#text). The app always writes both `option` on a `one` point (`null` included) and `options` on a `many` point (empty included), so a reader refuses an answer missing the one its point needs.

## Answered once, or cancelled

- A brief is answered once. A second answer is rejected by the server.
- Only a waiting brief can be cancelled, and a cancelled brief can no longer be answered. The server enforces both.

## A brief of a newer spec version

An agent-side client fetches and opens a brief's brief record after reading its metadata and before it polls for a status, acts on one, or requests any other record, so a brief of a newer spec version stops it before it waits or fetches an answer ([CLI](../cli/README.md), "The brief record first").

A response to a brief of a newer spec version is never accepted, whatever it holds: no rule the reader knows says what it means, so it is not checked against that content and nothing of it is shown or printed.

- **An app older than a brief** (its number is lower than the `spec` inside the brief) does not draw the brief's points and never sends an answer for it. It never looks for the brief's answer or outcome, in its own cache or from the server, since no rule it knows reads them. An answer sent anyway is refused with `426 upgrade_required`, judged by the number the CLI declared.

## An answer and a cancellation for one brief

Both records can be valid for one brief: the person answers on the phone while the agent cancels. The server stores only the first and refuses the other (`409 cancelled`, `409 already_answered`), so only a server that lies can hold both. A brief counts as answered or cancelled only once the record for the status the server gave has opened. Holding one valid record is never taken as proof the other does not exist, and a `409`'s code is never taken as proof of either.
