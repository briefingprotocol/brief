# Decision protocol

Part of [the Briefing Protocol spec](README.md). What a response means, how a brief is answered once or withdrawn, which rules a brief is read under, and what a client does with a brief of a newer spec version or a date it does not support. The shapes these rules apply to, and what a reader checks of a response, are in [Brief format](format.md), and the records that carry them in [Wire format](wire.md).

These are the decision rules of the first entry of the [changelog](changelog.md). A later entry says what it changes of them, and a brief's date says which entry's rules it is read under ([The brief's date](#the-briefs-date)).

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

## The brief's date

A brief's content declares the date of the [changelog](changelog.md) entry whose decision rules it was written under, as `protocol`. That date decides how the brief's response, outcome and cancellation are written and read: none of them carries a date of its own, and each is read under its brief's. Of the brief itself, `protocol` decides nothing [Brief format](format.md) checks: a reader checks a content by the rules of its spec version whatever `protocol` holds, or whether it is there at all ([Content](format.md#content)). It is a [date](README.md#dates) as the spec defines one, never a time, and the relay never sees it.

**Writing.** A writer puts `protocol` in every content it writes, as a JSON string holding a date: the date of the newest entry that changed the decision rules and that the writer implements in full. It is never taken from a clock or a build date. Unlike `spec`, it is not the lowest date that could express the brief: it is the date of the rules by which the writer reads the brief's answer, so a writer never writes an earlier one. A response, an outcome and a cancellation are written by the rules of their brief's date, whatever later entries their writer knows: an app that knows a later entry answers a brief dated at an earlier one by that earlier entry's rules. A brief written before the changelog has no `protocol`, and keeps its meaning, as below.

**Reading.** Once the brief record has opened and its content has passed every rule of [Plaintexts](format.md#plaintexts) for its spec version, a reader that speaks that spec version finds the brief's date from `protocol`, in exactly one of three ways. (A content of a newer spec version is read as [Content](format.md#content) says, and its `protocol` is not looked at.) A reader's newest known date is the date of the newest entry it implements ([Dates](README.md#dates)).

1. **Missing**: the content has no `protocol` key. The brief is read under the first entry, [2026-12-15](changelog.md#2026-12-15).
2. **Known**: `protocol` is a JSON string whose value is a [date](README.md#dates), and that date is not later than the reader's newest known date. The brief is read under the newest entry dated on or before it. A date earlier than the first entry's is read under the first entry.
3. **Unsupported**: `protocol` is a JSON string holding a date later than the reader's newest known date; or it is present and is not a date: a string of any other form (an empty string, a date with a time, one with white space around it, or one that names no real day, such as `"2026-02-30"`), a number, `true`, `false`, `null`, an array or an object. The brief's date is unsupported.

The string is read as its scalars once its JSON escapes are decoded: `"2026\u002d12\u002d15"` is the date `2026-12-15`, while `"２０２６-12-15"`, written with fullwidth digits, is not a date. A malformed `protocol` is not a malformed content: every reader of one spec version gives the same verdict on the bytes, readers that do not know `protocol` included, so a content whose `protocol` is not a date still opens, and the brief is shown as one the reader can't read rather than refused as a record that did not open.

**A brief whose date is unsupported** is treated exactly as a brief of a newer spec version (below and [Clients](clients.md#an-agent-side-client)): no rule the reader knows says what its answer means. A reader reads no decision of it: it does not draw its points, never writes an answer for it, and never reads its answer or outcome, from a cache or from the relay. An agent-side client stops once its brief record has opened, before it fetches the answer, so the brief is never marked picked up.

A response is valid by its brief's date's rules: readers that apply the same entry's decision rules to it in the same role give one verdict on it. Today there is one role: a response read as the answer to its brief, by the agent-side client that posted the brief and by every answering client of the inbox. A signoff's response is not an answer, and is read by the rules of [Sharing](sharing.md#the-signoffs-response), not these.

## A brief of a newer spec version

What an agent-side client does with such a brief, or with one whose date it does not support, is in [Clients](clients.md#an-agent-side-client), "The brief record first" and "A brief of a newer spec version".

- **An app older than a brief** (its number is lower than the `spec` inside the brief, or the brief's date is unsupported, [The brief's date](#the-briefs-date)) does not draw the brief's points and never sends an answer for it. It never looks for the brief's answer or outcome, in its own cache or from the server, since no rule it knows reads them. An answer sent anyway to a brief of a newer spec version is refused with `426 upgrade_required`, judged by the number the CLI declared; the relay never sees a brief's date, so nothing but the app's own rule keeps it from answering a brief whose date it does not support.

## An answer and a cancellation for one brief

Which record an agent-side client acts on when both are valid for one brief is in [Clients](clients.md#an-agent-side-client), "An answer and a cancellation for one brief".
