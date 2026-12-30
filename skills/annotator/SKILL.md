---
name: annotator
description: Open Annotator, a small local web app where the person highlights part of an HTML or PDF document, types or dictates what should change, and watches Claude change it on the page, with version history and HTML/PDF export. Use when someone wants to mark up, annotate, or revise a document themselves by pointing at it, edit an existing PDF, or review a finished Seneca piece hands-on ("let me mark this up", "open this in the annotator", "I want to tweak this PDF"). If they tell you the exact change to make to a source file, just make it instead.
---

# Annotator: point at it, say what changes

Describing a spot in a document ("the second line under the chart") is slower than pointing at it. Annotator lets the person highlight or box the part they mean and say what they want. Your job is to get it running with the right file; the editing happens between them and the page.

Paths below are relative to this skill's base directory. `README.md` has the full user guide and settings.

## 1. Check it fits
- **Good fit:** one-page PDFs, letters, reports, memos, and graphics, as static HTML or PDF.
- **Poor fit:** anything that runs on JavaScript (`slides` decks, `interactive-guide` guides, `gif-create` and `video-create` sources). Scripts don't run while editing, so these can look empty or stuck on one state. For a deck, import its exported PDF to mark up the wording, or edit the source directly.
- **It works on a copy.** Imports go to `~/Annotator`, and the original file never changes. If a Seneca source should stay the master, carry the final edits back into it afterwards.
- HTML that points at separate image or CSS files loses them on import. Import the PDF, or inline the files first.

## 2. Start it
It needs Node 18+, Claude Code signed in, and Chrome, on the person's own computer. There is nothing to install.
```bash
node server.js
```
Run it in the background, because it keeps running until stopped. It opens http://localhost:4177. If that port is taken, an Annotator is most likely already open, and it opens that one. Set `PORT` to use another. On a Mac they can double-click `Annotator.command` instead.

## 3. Hand over
Tell them:
- The full path of the file to import, by pressing **Import** or dropping it on the window.
- Drag across words or draw a box, say the change, press Enter. The note at the bottom right changes the whole document.
- **Export** saves HTML or PDF. Every version is kept, so nothing is lost.

Edits run through their own Claude Code sign-in and count towards its usage. If a request says Claude Code isn't signed in, they run `claude` in a terminal and sign in. Never do that for them.

## 4. If you change the app
`npm test` checks the editing code with a stand-in for Claude. `node test/live.js` makes four small requests to the real one.
