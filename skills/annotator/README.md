# Annotator

Highlight part of an HTML or PDF document, say what should change, and watch Claude change it on the page. It is a small web app that runs on your own computer and uses your own Claude Code sign-in.

## Start

You need [Node.js](https://nodejs.org) 18 or later, [Claude Code](https://claude.com/claude-code) signed in (run `claude` once), and Chrome.

On a Mac, double-click `Annotator.command`. Anywhere else, run `node server.js`. It opens http://localhost:4177. There is nothing to install or build.

## Use

- **Change words:** drag across them, type or dictate a note, press Enter.
- **Change an area:** drag a box, starting from an empty spot or on a picture.
- **Change everything, or write a new document:** use the note at the bottom right.
- **Dictate:** press Dictate, or Alt+D.
- **Keep going:** you can send more notes while Claude works. They are done in order.
- **Type it yourself:** highlight, then Type over. On a blank page, click and type.
- **Go back:** the big number is the version. Back and Forward step through them, and clicking the number lists them. Restore puts an old version on top as a new one, so nothing is ever lost.
- **Import and export:** HTML and PDF, both ways. You can also drop a file on the window.

## Good to know

- **PDF pages are rebuilt.** Text becomes editable in the PDF's own fonts. Lines, shading and photos become one picture behind it, which can be covered or moved down, but not redrawn. A form field becomes part of the picture. A letter the PDF never used may show in a similar font, because PDFs carry only the letters they need.
- **Scanned PDFs** have no text to highlight. Draw a box instead: Claude gets a picture of it and covers it with new text.
- **Scripts in documents do not run** while you edit, so a page that builds itself with JavaScript may look empty. Pictures and styles kept in separate files beside an imported HTML file are not brought along.
- **Privacy:** the document, or the part around your highlight if it is very long, goes to Claude. Dictation uses recognition on your computer when Chrome offers it, and Chrome's online speech service when not.
- Claude runs with no tools, so it can only answer with an edit. It can't read your files or run anything.
- Exporting to PDF uses Chrome, Edge or Brave in the background.

## Settings

Environment variables, all optional: `ANNOTATOR_MODEL` (default `sonnet`), `ANNOTATOR_EFFORT` (default `low`), `ANNOTATOR_HOME` (default `~/Annotator`, where documents and every version are kept), `PORT`, `ANNOTATOR_CLAUDE` and `ANNOTATOR_CHROME` (paths to the programs).

`npm test` checks the editing code with a stand-in for Claude.

The app includes pdf.js (Apache 2.0), morphdom (MIT) and Libre Franklin (OFL).
