# Decision protocol

Part of [spec 1.0](README.md). What a response means, how a brief is answered once or withdrawn, and what a client does with a brief of a newer spec version. The shapes these rules apply to, and what a reader checks of a response, are in [Brief format](format.md), and the records that carry them in [Wire format](wire.md).

## Answering a brief

- A point's answer is an option id, a note, or both, unless the point is left to the overall note (below).
- **A point left to the overall note** is one whose answer chooses no option (`option: null` on a `one` point, `options: []` on a `many` point, and so always on a point with no options) and has an empty note (`""`). It is valid only when the response's own `note` is not empty, which then answers for it. Any number of a response's points may be left to the overall note, from one to all of them, and the others are answered as the rest of these rules say. With an empty overall note, no point may be left: choosing no option needs the point's own note.
- Where a note is needed, the app sends the answer only when the note [says something](format.md#text): it holds at least one scalar that is not white space. It sends a point left to the overall note only when the overall note says something. A reader asks of a needed note, and of the overall note a left point needs, only that it is not empty (`""`), since an answer the app has sealed can't be sent again ([Writing and reading](format.md#writing-and-reading)).
- An option with `requiresNote: true` only means something with words, such as "Approve with changes": a response that chooses it (alone, or among several on a `many` point) needs a note on that point, or it is invalid, whatever the overall note says: a point that chooses an option is never left to the overall note. It is a property of the option, not a kind of point: a free-text point's note is required already, unless the point is left to the overall note.
- A note may have white space at its ends: the app trims a note before sealing, and a reader never refuses one for it. Its length is counted as it was sealed, white space included ([Writing and reading](format.md#writing-and-reading)).

## Reading a response

What a reader checks of a response, the notes these rules need included, is in [Response](format.md#response).

## Answered once, or cancelled

- A brief is answered once. A second answer is rejected by the server.
- Only a waiting brief can be cancelled, and a cancelled brief can no longer be answered. The server enforces both.

## A brief of a newer spec version

What an agent-side client does with such a brief is in [Clients](clients.md#an-agent-side-client), "The brief record first" and "A brief of a newer spec version".

- **An app older than a brief** (its number is lower than the `spec` inside the brief) does not draw the brief's points and never sends an answer for it. It never looks for the brief's answer or outcome, in its own cache or from the server, since no rule it knows reads them. An answer sent anyway is refused with `426 upgrade_required`, judged by the number the CLI declared.

## An answer and a cancellation for one brief

Which record an agent-side client acts on when both are valid for one brief is in [Clients](clients.md#an-agent-side-client), "An answer and a cancellation for one brief".
