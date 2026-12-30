# Running the company on Claude's cloud

The pieces that run the company as Claude Code scheduled tasks.

- `board/`: the company board page. Build with `node build.mjs` (needs `lucide-react`;
  set `LUCIDE_ICONS` to its `dist/esm/icons` folder), then `node test.js phone` and
  `node test.js wide` (needs Playwright).
- `gate/`: the one slow, limited way to outside websites (`setup.sh`) and its checks (`test.py`).
- `handbook.md`: the rules every agent reads. The live copy is on the board.
- `../usage-guard/`: keeps part of the Claude plan free for the owner.
