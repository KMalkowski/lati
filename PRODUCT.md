# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Self-directed adults who learn for work or curiosity, with no teacher or syllabus. They get stuck because they skipped or half-learned something earlier. Books and video courses don't work well for them, often because of focus (such as ADHD) or because it isn't hands-on enough.

**Their job:** find the missing pieces under the thing they want to understand, fill them in, then climb back up.

First testers: the developer, their partner and a few friends, all on Mac. Students stuck on a course are a later audience.

## Product Purpose

The learner says what they want to understand. Lati finds the ideas that goal rests on, measures which ones they already hold, teaches the rest one reasoning step at a time, and brings them back in spaced practice.

Success means learners come back to practice and finish a goal they had been stuck on.

## Positioning

Lati looks for the missing pieces under a goal instead of teaching from the top. An idea counts as learned only when the learner shows it or says they already know it. It runs on the AI subscription the learner already pays for, and their data is stored on their own Mac.

## Operating Context

- A macOS desktop app (Electron) whose screens are a web app in `apps/web`. `apps/desktop` is the shell and local server.
- Phones and other computers use the same web app in a browser, paired over Tailscale while the Mac stays awake. Each browser has its own workspace.
- **Phones are equal to the Mac.** Every screen must work fully and feel right on a phone. The limits on paired devices listed below still apply.
- Learning happens in short sessions, three graded questions by default.
- Learners can bring a PDF, picture, Markdown or text file to a goal.
- The tutor is Claude Code or Antigravity, installed and signed in by the learner. Steps can be slow, so waiting is a normal state.

## Capabilities and Constraints

- **Main screens:** Today, lesson chat, Plan (Focus, List, Full map), Library, Practice, knowledge map, Settings.
- **Loop:** outline, "Where you are", teach, final task, practice.
- **Facts:** agreed names, symbols, dates and values are recalled, not derived. Each has its own reviews and history, apart from understanding.
- **Terms:** goal, milestone, idea (called a claim in code), fact, quick recall, known, parked ("still to crack"), Ready now, Practice.
- Paired devices cannot open Mac files, change provider credentials, manage devices or run desktop imports and exports.
- Lessons can show step diagrams, comparisons and number plots built from structured data. They cannot run scripts from the tutor.
- The production build loads over `file://` with a strict content policy, so fonts, scripts and images must ship with the app.
- **Planned:** a native iOS app comes next. Whether it connects to the Mac or a hosted service is undecided.
- The app is open source under MIT.

## Brand Commitments

- **Name:** Lati, said "LAH-tee". The hidden joke behind the name belongs on the About screen only and is never shown up front.
- **Icon:** two open pages forming an L, white on green: `apps/web/public/lati.png`, drawn by `apps/desktop/scripts/icon.swift`. `assets/icon.svg` is an old blue "LH" logo; do not use it.
- **Voice:** a patient colleague. Plain words, short paragraphs, no guilt.
- The visual system, named Pine, is in `DESIGN.md`. Lesson and Plan rules are in `docs/design-system.md`.

## Evidence on Hand

- Learning design: `docs/mvp-spec.md` and `docs/proposals/`. Where the spec and README disagree on what exists today, trust the README and the code.
- No testimonials, usage numbers, press or learning results exist. Do not invent any.

## Product Principles

1. **Go under the goal.** Find the missing piece before explaining the thing on top of it.
2. **Be honest about progress.** Finishing a session is not mastering an idea, and picking an answer is not recalling it. Only shown understanding, or the learner's own "I know this", counts.
3. **Never make the learner feel bad.** No red alarms, no shaming over lost streaks. A found gap is progress.
4. **One clear next step.** Give one idea, one example and one action at a time.
5. **Keep assessments clean.** Never leak answer hints into a question.

## Accessibility & Inclusion

- Body text contrast of at least 4.5:1, and 3:1 for meaningful graphics, in light and dark.
- Color is never the only signal. Outcomes also have a word, icon, shape or weight.
- Everything works by keyboard, with visible focus.
- Motion is brief and respects reduced motion.
- Design for learners who struggle with focus.
