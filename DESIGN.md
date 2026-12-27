---
name: Lati
description: A calm field guide for learning, with one green for the next step
colors:
  canvas: "#fbfcf9"
  surface: "#fffffe"
  raised: "#f3f4f1"
  sunken: "#f3f4f1"
  line: "#dcded9"
  line-strong: "#bbc1b8"
  ink: "#1b1d19"
  ink-2: "#5c5f58"
  ink-3: "#656961"
  accent: "#216c51"
  accent-hover: "#055b41"
  accent-ink: "#fbfcf9"
  accent-soft: "#e3f0e9"
  known: "#216746"
  known-soft: "#e2f2e7"
  unknown: "#73786f"
  parked: "#805711"
  parked-soft: "#f8f0da"
  warn: "#8b490e"
  warn-soft: "#fff2dc"
  danger: "#ae3029"
  danger-solid: "#ae3029"
  danger-ink: "#ffffff"
  edge: "#868e84"
  canvas-dark: "#131412"
  surface-dark: "#1d1e1b"
  raised-dark: "#1d1e1b"
  sunken-dark: "#191a18"
  line-dark: "#323330"
  line-strong-dark: "#50534e"
  ink-dark: "#eef0eb"
  ink-2-dark: "#a7aba3"
  ink-3-dark: "#999e95"
  accent-dark: "#93cdb3"
  accent-hover-dark: "#acddc6"
  accent-ink-dark: "#131412"
  accent-soft-dark: "#20382f"
  known-dark: "#96d9ae"
  known-soft-dark: "#1e382b"
  unknown-dark: "#989e94"
  parked-dark: "#e8bc75"
  parked-soft-dark: "#392e19"
  warn-dark: "#f8ba77"
  warn-soft-dark: "#392c1b"
  danger-dark: "#ff938c"
  danger-solid-dark: "#b8392f"
  danger-ink-dark: "#ffffff"
  edge-dark: "#8d9389"
typography:
  display:
    fontFamily: "'Iowan Old Style', Georgia, serif"
    fontSize: "36px"
    fontWeight: 400
    lineHeight: 1.14
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "'Iowan Old Style', Georgia, serif"
    fontSize: "26px"
    fontWeight: 400
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 600
  lesson:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.72
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
  control:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    letterSpacing: "0.025em"
  mono:
    fontFamily: "'SF Mono', ui-monospace, Menlo, monospace"
    fontSize: "0.88em"
    fontWeight: 400
rounded:
  md: "6px"
  lg: "8px"
  xl: "12px"
  2xl: "16px"
  full: "9999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "6px 14px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
    textColor: "{colors.accent-ink}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-2}"
    rounded: "{rounded.lg}"
    padding: "6px 14px"
  button-quiet:
    textColor: "{colors.ink-2}"
    rounded: "{rounded.lg}"
    padding: "6px 10px"
  button-quiet-hover:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
  button-danger:
    backgroundColor: "{colors.danger-solid}"
    textColor: "{colors.danger-ink}"
    rounded: "{rounded.lg}"
    padding: "6px 14px"
  question-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.2xl}"
  answer-choice:
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "8px 12px"
  answer-choice-selected:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.ink}"
  badge-known:
    backgroundColor: "{colors.known-soft}"
    textColor: "{colors.known}"
    rounded: "{rounded.full}"
    padding: "2px 8px"
  badge-partly:
    backgroundColor: "{colors.parked-soft}"
    textColor: "{colors.parked}"
    rounded: "{rounded.full}"
    padding: "2px 8px"
  chip:
    textColor: "{colors.ink-2}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
  figure:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.2xl}"
    padding: "20px"
  input:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "8px 12px"
  composer:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.2xl}"
    padding: "8px"
  nav-row:
    textColor: "{colors.ink-2}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 10px"
  dialog:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.xl}"
    padding: "20px"
    width: "380px"
---

# Design System: Lati

## Overview

**Creative North Star: "The Field Guide"**

Lati looks like a well-made field guide: a calm book you carry with you, easy to read, with things to try and a map tucked inside. Reading comes first. A serif title opens the page, one column of text carries the explanation, and an experiment, a question or the plan appears where it helps.

Controls are quiet and precise. Surfaces are flat, lines are thin and buttons are small. One green, Pine, marks the next step. The rest stays in soft, slightly green neutrals so the lesson holds the attention. The system has a light and a dark version of equal standing, chosen by the device.

Lati is not a course platform: no video thumbnails, course tiles, completion percentages or certificates. It is not a busy dashboard: no rows of number tiles, dense charts or many panels at once. It is not a chatbot: no endless stream of bubbles, purple gradients or sparkles.

**Key Characteristics:**

- One reading column, about 680px of text
- Serif titles, system font for everything else
- One accent color, used for the next step
- Flat surfaces with thin lines; shadows only on things that float
- Light and dark are equal, and so are phone and Mac

Rules for teaching, lesson flow and the Plan screen are in `docs/design-system.md`. The color source in code is `apps/web/src/styles.css`.

## Colors

Soft neutrals with a hint of green, one deep green for action, and a small set of outcome colors. Each color has a light value and a `-dark` value. Components use the role name and never pick a mode themselves.

### Primary

- **Pine** (`accent`): the next action, the current selection, progress, links and the active part of a diagram.
- **Deep Pine** (`accent-hover`): hover on solid Pine. It gets darker in light mode and lighter in dark mode.
- **Pine Mist** (`accent-soft`): a selected answer, the current idea in the Plan and gentle notices.
- **On Pine** (`accent-ink`): text and icons on solid Pine.

### Secondary

Outcome colors. Each has a soft version for backgrounds.

- **Moss** (`known`): an idea the learner holds, or a right answer.
- **Amber** (`parked`): set aside, partly right, or a guess.
- **Rust** (`warn`): something failed and can be retried.
- **Brick** (`danger`, `danger-solid`): deleting or disconnecting. Never used for a wrong answer, which stays neutral.

### Neutral

- **Page** (`canvas`): the reading background.
- **Sheet** (`surface`): cards, dialogs, menus and fields that sit on the page.
- **Quiet** (`raised`): figures, the learner's own messages, hover states and code.
- **Edge of Page** (`sunken`): the sidebar and disabled buttons.
- **Hairline** (`line`): decorative dividers and card borders.
- **Firm Line** (`line-strong`): borders that carry meaning, such as an answer letter, and hover borders.
- **Ink** (`ink`), **Soft Ink** (`ink-2`), **Faint Ink** (`ink-3`): main text, supporting text, and hints or timestamps.
- **Stone** (`unknown`) and **Link Line** (`edge`): ideas not yet known, and the lines between ideas.

### Map colors

The knowledge map uses eight topic hues, one per learning path (`--color-topic-0` to `--color-topic-7`), plus a gray for the rest. They have their own light and dark values in `styles.css`.

**Umber** (`fact`, `#8b581c` light, `#e0b66f` dark) marks facts on the map and in the Plan, always with a square shape or a dashed line.

### Named Rules

**The Next Step Rule.** Pine marks what to do next, what is selected or how far you are. If something green is none of these, make it neutral.

**The Never Color Alone Rule.** Every outcome also has a word, icon, shape or weight. The screen must still make sense in gray.

**The Map Keeps Its Hues Rule.** Topic hues stay on the knowledge map. They never decorate lessons, buttons or cards.

## Typography

**Display Font:** Iowan Old Style (then Georgia, serif)
**Body Font:** the Apple system font (then Inter, system-ui)
**Mono Font:** SF Mono (then Menlo)

The serif gives titles the voice of a book. The system font keeps lessons and controls clear and familiar. All fonts come from the device; none are downloaded.

### Hierarchy

- **Display** (400, 36px, 1.14 line height, tight tracking): one page or lesson title. 28px on phones.
- **Headline** (400, 26px, 1.25): concept and milestone titles inside a page, in the serif. Observed from 23px to 32px.
- **Title** (600, 14.5px): dialog titles. 17px on phones.
- **Lesson** (400, 16px, 1.72): the explanation. 17px and 1.68 on phones. Headings inside a lesson use the serif at 1.55 times the text size.
- **Body** (400, 14px): general app text. Tutor text outside a lesson is 15px at 1.65.
- **Control** (500, 13px): buttons, menus, card labels and sidebar rows. 14.5px to 15px on phones.
- **Label** (500, 11px, uppercase, slightly wide tracking): sidebar sections.
- **Mono** (0.88 of the text around it): code, on a Quiet background with a Hairline border.

Numbers that change or line up use equal-width digits.

### Named Rules

**The Serif Is for Titles Rule.** The serif names a page, a lesson, an idea or a figure, and may show one large number. Buttons, labels, questions and paragraphs use the system font.

**The 16px Field Rule.** On touch screens every text field is at least 16px, or iOS zooms the page.

## Layout

A sidebar and one main column. The sidebar is 248px wide. Lessons hide it, so the page is only the text.

- **Reading column:** 720px with 24px side padding, leaving about 672px for text. Today is 740px, Library 780px and Settings 760px.
- **Top strip:** 52px, 56px on phones. It holds the window controls on the Mac.
- **Spacing:** a 4px base with 2px half steps inside small controls. Controls sit 8px apart, cards have 16px to 20px of padding, and figures have 24px above and below.
- **Lesson rhythm:** paragraphs are one line-size apart. The current lesson starts 56px below the last one, 28px on phones.

**Phones** (767px and narrower) are equal to the Mac:

- The sidebar becomes a drawer, up to 320px wide or 86% of the screen.
- Dialogs become sheets attached to the bottom edge, with full-width buttons.
- Side padding is 16px, and content clears the notch and home bar.
- The app shrinks above the keyboard, so the answer box stays in view.
- The Plan's milestone rail becomes a strip that scrolls sideways. It names the current milestone, so the title above the map goes away.
- The Plan's zoom controls float over the map's bottom corner. "Find current" and the main action sit in a bar at the bottom.
- An idea's details open as a sheet from the bottom.
- On an upright phone the full map grows downwards.
- A phone on its side keeps the milestone rail and uses the same compact Plan controls.
- Anything shown on hover is always visible on touch screens.

The Plan and Today cards also adapt to their own width, not only the window's.

### Named Rules

**The One Column Rule.** A lesson has one column. The plan, help and quick questions open over it or beside it on request.

**The Thumb Rule.** On phones, main actions are at least 44px tall and icon buttons at least 40px.

## Elevation & Depth

Flat by default. Depth comes from the step between Page, Sheet and Quiet, plus a Hairline border. Shadows mean something is floating or can be typed into.

### Shadow Vocabulary

- **Card** (`0 1px 2px rgb(0 0 0 / 0.03)`): question cards. Barely visible.
- **Composer** (`0 1px 2px rgb(0 0 0 / 0.04), 0 8px 24px -12px rgb(0 0 0 / 0.12)`): the message box.
- **Today** (`0 4px 18px -12px #0002`): the current goal card.
- **Menu** (Tailwind `shadow-lg`): menus, help notes and short messages.
- **Dialog** (Tailwind `shadow-2xl`): dialogs, over a 25% black layer, 45% in dark mode.

### Named Rules

**The Floating Rule.** Only things that open over the page get a clear shadow. If it is part of the page, use a border or a Quiet background.

## Shapes

Gently rounded, and rounder as things get bigger.

- **6px:** menu rows, sidebar rows and small icon buttons.
- **8px:** buttons, fields, answer choices and menus.
- **12px:** dialogs, notices and finished cards.
- **16px:** the open question card (14px on phones), figures, the message box and the current goal.
- **Full:** result badges, suggestion chips, the send button and status dots.

Borders are 1px. Selected or current items change border color, and the center idea in the Plan uses 1.5px. A learner's own message has one tighter corner at the bottom right. Icons are thin line icons (Lucide), usually 13px to 16px, and take the text color.

## Components

Quiet and precise: small, flat, clearly labeled, and easy to tell apart by state.

### Buttons

- **Primary:** solid Pine with On Pine text, 8px corners, 6px by 14px padding. Hover moves to Deep Pine. Disabled fades to 60%. Use one per card or dialog.
- **Secondary:** Sheet background with a Hairline border. Hover makes the border firmer and the text darker.
- **Quiet:** text only in Soft Ink, with a Quiet background on hover. For "I don't know", "Hint" and similar ways out.
- **Danger:** solid Brick with white text, only inside a confirm dialog, where Cancel has focus first.
- **Not ready yet:** when only "how sure" is missing, the Answer button is Pine Mist with Pine text and says what is missing when pressed.
- **Focus:** a 2px Pine outline, 2px away from the control.

### Question card

The signature component. A Sheet card with a Hairline border and a header strip that names the kind of question ("Where you are", "Your turn", "Predict") with an icon. Then the question, the answer area, and actions at the bottom right. On phones the main action fills the card's width, 48px tall, below the quiet ones.

- **Answer choices:** full-width rows with a circled letter. Selected rows turn Pine Mist with a Pine border and a solid Pine letter. Square boxes mean more than one answer is allowed.
- **How sure:** five joined steps, 28px each. On phones they fill the card's width and are 44px tall. Steps 1 and 2 are amber because they count as a guess. The chosen level is also written in words.
- **Result badge:** a small pill with an icon and words: "Got it" in Moss, "Partly" in Amber, "Not yet" in neutral gray.

### Chips

Full pills with a Hairline border and Soft Ink text. Suggested help uses Pine Mist with Pine text. Chips fill in or ask something. They are not status labels.

### Cards and figures

Lesson figures sit on Quiet with 16px corners, 20px of padding, no border and a serif title. Notices use the soft color of their meaning. Avoid cards inside cards beyond a single Quiet inset.

### Inputs and message box

Fields have a Page or Sheet background, a Hairline border and 8px corners. The message box is larger, with 16px corners, a round 32px send button (40px on phones) and a soft Pine ring when active. Errors appear as Rust text right below the field.

### Navigation

Sidebar rows are 32px tall, 44px on phones, with a 15px icon. The current row gets a light ink tint, not Pine. A solid Pine count means reviews are due. A gray count is only information.

### Menus and dialogs

Menus are Sheet panels with 8px corners and 4px of padding. Dialogs are up to 380px wide, or 560px for a quick question. Both return focus to where it was. An idea's details keep their actions pinned at the bottom while the text scrolls.

### Idea nodes

In the Plan, ideas are Sheet boxes with a firm border and 13px corners. The current idea is larger (19px text) with a Pine border. Lines between ideas are thin and neutral. A faint dot grid marks the area that can be dragged.

### Quick recall

A card like the question card. It shows the question in Soft Ink, the cue in the serif, one field or a list of options, then the answer in the same place. "Not now" is always there. It never asks how sure the learner is. Results say Recalled, Recognized, Shown or Not yet in words.

### Facts on the map

Solid lines are reasoning. A dashed Umber line without an arrow leads from an idea to a fact it uses. Facts are small squares, filled by how much is held. More than four in a set become one stacked square.

### Motion

Motion is short and explains a change. New items rise 4px in 220ms, and the drawer slides in over 240ms. While the tutor works, three dots bounce gently. A small celebration may follow a real win: an idea learned, a milestone reached or a goal finished. With reduced motion on, these animations stop and nothing is lost.

## Do's and Don'ts

### Do:

- **Do** keep lesson text in one column of about 680px, at 16px on the Mac and 17px on phones.
- **Do** use Pine for one main action per card or dialog.
- **Do** pair every outcome color with a word or icon.
- **Do** keep text contrast at 4.5:1 or higher and meaningful graphics at 3:1 or higher, in light and dark.
- **Do** check every screen at phone width, with 44px main actions and nothing that needs hover.
- **Do** use role names from `styles.css`, so dark mode works without extra code.
- **Do** ship every font, image and script with the app. The production build blocks outside files.

### Don't:

- **Don't** make it look like a course platform, with video thumbnails, course tiles, completion percentages or certificates.
- **Don't** make it look like a busy dashboard, with rows of number tiles or many panels at once.
- **Don't** make it look like a chatbot, with purple gradients, sparkles or bubbles around the tutor's text.
- **Don't** use red for a wrong answer. "Not yet" is neutral gray.
- **Don't** put a clear shadow on anything that is part of the page.
- **Don't** set buttons, labels or paragraphs in the serif.
- **Don't** use topic hues outside the knowledge map.
