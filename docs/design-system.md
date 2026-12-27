# Lati · Pine

Pine is the default in both macOS appearances. Give the learner one idea, one example and one clear next action. Use the reading rhythm of a field guide, a lab for trying things, and a map for seeing where the lesson leads.

## Color

The source of truth in code is `apps/web/src/styles.css`. Components use role names. The seven core values below are the approved sRGB equivalents of the Pine OKLCH scale.

| Role | CSS token | Light | Dark |
| --- | --- | --- | --- |
| Canvas | --color-canvas | #FBFCF9 | #131412 |
| Quiet surface | --color-raised | #F3F4F1 | #1D1E1B |
| Divider | --color-line | #DCDED9 | #323330 |
| Secondary text | --color-ink-2 | #5C5F58 | #A7ABA3 |
| Text | --color-ink | #1B1D19 | #EEF0EB |
| Action | --color-accent | #216C51 | #93CDB3 |
| Action hover | --color-accent-hover | #055B41 | #ACDDC6 |

Use canvas for reading and quiet surfaces for navigation and experiments. Floating panels use a separate surface. Put canvas-colored text on solid actions. Keep dividers decorative. Actionable controls need a label, focus treatment and visible state. Reserve Pine for the next action, selection, progress and the active part of a diagram.

Use known, parked, warning and danger tokens for outcomes, with a word or icon. Topic hues belong to the knowledge map. A change in shape, weight or label should carry every important distinction without color. Check both modes at 4.5:1 for body text and 3:1 for meaningful graphic details.

## Layout and type

- Use the Mac system font for body text and controls. Set lesson text at 16px with generous line spacing. Use Iowan Old Style or Georgia for page and concept titles, and SF Mono for code.
- Keep the reading column near 680px. Use 4px spacing increments, 8px control corners and 12–16px panel corners. Leave breathing room between the explanation, experiment and question.
- In Plan, keep milestone numbers, colors and status labels together. Keep the title, view controls and Ready now count in place across milestone changes. On phones the milestone strip carries the title. Open details over the map so the layout stays still.
- Start Focus at 100% with a 19px center title and 16px connected ideas. Reserve Pine for the current idea and its path. Keep zoom and Fit visible above the map (over its corner on phones) and show a readable label on hover or keyboard focus when zoomed out.
- Open lessons with navigation and detailed progress tucked away. Keep the sidebar toggle, lesson plan, current question and session recap reachable. Preserve the full transcript and links from the library.
- Give the answer one visible writing area. Open help on request, keep drafts and allow a return to the same question. Show the path back from a background lesson.
- Recognize a concrete idea the learner got right. Distinguish completing a session from mastering a concept. Keep motion brief and respect reduced motion.

- Keep reasoning and facts apart in every diagram: solid with an arrow for what an idea rests on, dashed without one for a fact it uses. Show recalled out of attempts, and label recognition as such.

## Teaching

Write like a patient colleague. Name the reasoning that worked and isolate the next step. Prefer short paragraphs, one worked example and a diagram people can change. Use plain labels and keyboard controls. Keep the explanation useful without interaction. Leave assessments free of answer hints.
