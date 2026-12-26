# Context Attachments

Status: Built

## Goal

Words and SQL say what an entry means. Often the quickest way to understand it is to see it: the dashboard a metric is used on, or a chart that looks the way someone likes. Or a document that explains it at length. People can attach as many charts, dashboards, and documents to an entry as they think it needs, and AI apps read them as examples.

This extends [Context](20261224090028-context.md).

## Requirements

### What can be attached

- **Every type of entry can have attachments,** the organization's and people's own: a glossary entry, segment, metric, note, or preference.
- **Whoever writes the entry decides what's worth attaching.** Glint asks for none, suggests none, and doesn't judge whether one fits.
- **An attachment is a chart, a dashboard, or a [document](20261225120216-documents.md).**
- An attachment has a name and a description of its own, to say what to notice in it. They start as those of what was copied.

### Copies, never links

- **Attaching copies everything:** a chart's SQL, config, and filters; all of a dashboard's charts, text, layout, and filters; or a document's whole body, with the values chosen for its charts.
- **From then on they're separate.** Changing, moving, sharing, or deleting the original does nothing to the copy, and changing the copy does nothing to the original. The copy keeps no link to where it came from.
- **A copy changes only when someone changes it in the entry.** That's a change to the entry, so it has a version with who and why. For the organization's, an admin makes or approves it.
- **A saved chart that a document links to is copied too.** In a document, a linked chart is the saved one as it is now, which would change the entry without anyone meaning to. In the entry it's a chart of the copy's own, in the same place, with the same values. A link to a chart that was deleted shows nothing, so it's left out. A document that links to a chart the person can't open can't be attached until that link is taken out.
- **A card that points to a dashboard or a document stays a card,** as an address in text does. It only says where to find something, and shows its name to those who can open it.
- **A document's images are copied in the image bucket,** so the entry still has them when the document or its images are deleted.
- To get a newer version of the original, remove the copy and attach it again.
- As with any chart, results aren't stored. A copy runs when it's opened, so its numbers are today's.

### A metric's chart is still its own

A metric has one approved chart for each connection, which `run_metric` and `show_metric` answer with. Attachments are beside it, and never used in its place. So a metric can have any number of attached charts without anyone wondering which one is right.

### Who sees what

This follows the rule for the rest of Context:

| | Who |
|---|---|
| Names, descriptions, the titles of a dashboard's or document's charts, and all of its text and images | Everyone who can see the entry, Viewers included |
| A chart's SQL, config, filters, their values, and results | Whoever can query its connection |
| The name of a dashboard or document that a card points to | Whoever can open it |

- **The folder it came from doesn't matter any more.** So attaching something from a private folder to one of the organization's entries shows it to more people. The form says so.
- Attaching or changing a chart needs Can query on its connection. Attaching a dashboard or document needs it for all of its charts, since leaving some out would say something different.
- Someone who can't query the connection of one chart in an attached dashboard or document can still change the rest. That chart stays as it is.

### On the website

- The form has **Attached** for every type, with **Attach a chart**, **Attach a dashboard**, and **Attach a document**. Each attachment can be renamed, described, edited, and removed.
- **Edit** opens a chart in the chart editor, and a dashboard on its grid, where charts and text can be added, changed, moved, and removed, as on any dashboard. A document opens in the document editor, and its charts from there in the chart editor. Nothing is saved until the entry is.
- In an entry's document, charts are new or copied in. None can be linked to.
- An entry's page lists what's attached. Each opens on its own page, where the filters of a chart or dashboard can be used. A document reads as it was written, with its values.
- A review of a suggestion lists what would be attached, changed, and removed, and opens each.

### In AI apps

- `get_context` lists an entry's attachments: the name, description, kind, and chart titles of each. `find_context` says how many there are.
- `get_context_attachment` opens one, with its SQL. They're apart because a few dashboards would fill an app's context.
- `save_context` and `suggest_context` attach a copy of a saved chart, dashboard, or document, given its ID. They also rename and remove attachments. One that's sent back with only its ID stays as it is.
- An app can't change what's inside a copy. People do that on the website. Describing whole dashboards and documents in three tools would cost every conversation, whether it uses them or not.

## Design

- `context_attachments` holds each entry's attachments: kind, name, description, the connections it uses, and its content as JSON. One table for every kind, so that another kind needs no new table.
- Each version and suggestion holds its attachments in full, as it does charts, so the history says exactly what an entry showed. Lists of versions and suggestions are read without the content.
- A fingerprint of the content says whether it changed. What didn't change isn't checked again.
- What's on a dashboard is checked by the same code as a dashboard's, and what's in a document by the same code as a document's. The website uses the same editors for both.
- `context_images` says which images each entry and suggestion holds, with their earlier versions. Whoever can read one of them can load its images, and an image is deleted from the bucket only once neither a document nor an entry has it.
- An image added in the entry's form is uploaded before the entry is saved. Until then only the person who added it can load it, and it's deleted later if the entry is never saved with it.
- An attached chart counts among the charts that use a connection, and among those with a segment's old condition. If its connection is deleted, the entry needs attention.
- Tables that attached charts read don't make an entry come up as a hint for those tables. An example of how someone likes charts says nothing about the tables in it.
- Limits: 50 attachments on an entry, and 4 MB together.

## Acceptance Criteria

- [x] Every type of entry, the organization's and one's own, can have several charts, dashboards, and documents attached.
- [x] Changing or deleting the original changes nothing in the entry, and changing the copy changes nothing in the original.
- [x] Changing a copy adds a version to the entry's history. For someone who isn't an admin, it's a suggestion.
- [x] A document's copy shows its text, charts, values, and images once the document and the charts it linked to are deleted.
- [x] Everyone who can read an entry reads its document's text and images. Its charts show only for those who can query their connections.
- [x] A metric with charts attached still answers with its own chart.
- [x] Someone who can't query a chart's connection sees its title, and never its SQL. They can't attach it, or change it.
- [x] An AI app attaches a saved chart, dashboard, or document by its ID, sees it listed in the entry, and opens it with its SQL.
- [x] An app that sends an attachment back with only its ID leaves it as it is.
- [x] A review says what would be attached, changed, and removed.
- [x] The tools stay within the size limit.
- [x] Its main journey has an end-to-end test.

## Later

- **Folders** were considered and left out. People attach what matters from one, rather than all of it.
- AI apps changing what's inside a copy.

## Decisions

1. **Copies, not links,** so that nothing in Context changes unless someone means it to.
2. **Anyone writing an entry chooses what to attach,** for every type.
3. **Charts, dashboards, and documents.** Documents came once Glint had them.
4. **Charts that a document links to become copies,** while its cards stay cards. A linked chart is part of what the document shows. A card isn't.
