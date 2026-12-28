# Diagram

**Status:** Trying. See it in Schema, and at `/playground/design`.

A database's tables are boxes, joined by lines where one refers to another. The picture answers "what's in here, and how does it hang together?" before anyone reads a list. See [the spec](../specs/20261228080159-schema-viewer.md).

## How it looks

| Part | Looks |
|---|---|
| A table | A box with its name, and only the columns that connect it: its primary key, with a key, and its foreign keys, with a link. **+ 4 columns** stands for the rest. |
| A foreign key | One gray line, from the column that refers to the one it refers to, with an arrow there. |
| The chosen table | An outline in Glint's violet, lifted, with every column. Its lines are violet too, and what they lead to stays clear. |
| Everything else, while something is chosen or searched for | Faded, and still in its place. |
| Far away | Boxes show only their names, larger. |

## Why

- Keys are what the lines join, so they're what a picture of connections needs. All the columns at once would make boxes so tall that few fit on the screen.
- Fading rather than hiding keeps the picture still, so people learn where things are.
- What's referred to is on the left, so the tables that much depends on, such as customers, are found on one side.

## Rules

- **Only for looking.** Glint works out where tables go, the same way every time, and nothing can be dragged or joined.
- **An open box lies over its neighbors.** Nothing moves to make room for it.
- **Violet is for what's chosen,** as [color](color.md) has it. Lines don't get colors of their own, which would seem to mean something.
- **It says what it leaves out,** such as foreign keys that lead to tables in other schemas.
- **Boxes [lift](lift.md)** when hovered, as anything that can be clicked does.

## In the code

- `website/src/features/schema/SchemaDiagram.tsx` draws it with React Flow. The boxes are Glint's own.
- `website/src/features/schema/places.ts` works out where boxes go, with dagre. It has the sizes that `website/src/design/schema.css` draws them with, so a change to one is a change to both.
- `--glint-diagram-line`, `--glint-diagram-chosen`, `--glint-diagram-edge`, and `--glint-diagram-surface` are its colors.

## Still open

- **What a table means.** A box could show what Context says about its table.
