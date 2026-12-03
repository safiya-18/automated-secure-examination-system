# Phase 08: Real QR Code Dispatch & QBank File Import System — Implementation Plan

**Goal:** Replace the simulated QR grid with a real downloadable QR code and provide a full `.csv`/`.json` QBank file import workflow across both Quiz Editor and Question Bank.

## Tasks

### Task 1: Real QR Code in `ShareQuizModal.jsx`
- **Files:** `client/package.json`, `client/src/components/ShareQuizModal.jsx`
- **Implementation:**
  - Install `qrcode.react`.
  - Render `<QRCodeCanvas value={examUrl} size={184} level="M" includeMargin />` when `isValidMongoId` is true.
  - Add a `Download QR` button that exports the `<canvas>` as `quix-exam-${rawId}.png`.
  - Show a clear disabled/unsynced state if `!isValidMongoId`.

### Task 2: Shared QBank File Import Component & Integration
- **Files:**
  - `client/src/components/QBankImportModal.jsx` (or shared `QBankImporter.jsx` used inline in `QuizEditor.jsx` and inside a modal in `QuestionBank.jsx`)
  - `client/src/pages/faculty/QuizEditor.jsx`
  - `client/src/pages/faculty/QuestionBank.jsx`
- **Implementation:**
  - Create a reusable `QBankImporter` component supporting:
    - Drag-and-drop & `<input type="file" accept=".csv,.json">` file upload (auto-detects format from extension).
    - Paste/edit textarea fallback.
    - Downloadable `.csv` and `.json` sample templates + "Insert Sample Template" button matching `questionCsvParser.js` schema.
    - Sends `{ csv: text }` for CSV (letting backend RFC-4180 parser handle quoted fields, BOM, `true-false`, and `OptionA..E`) and `{ questions }` for JSON.
    - Renders structured backend `errors` (`Row X [field]: message`) and `insertedCount` / `errorCount` summary.
  - Wire `QBankImporter` into `QuizEditor.jsx` Tab 3 (`activeTab === 'bulk'`) and into a new **Import QBank File** button + modal on `QuestionBank.jsx` (with quiz selector).

### Task 3: Verification & Tests
- **Files:** `client/test/testShareAndImport.test.jsx`
- **Verification:**
  - Vitest component tests for `ShareQuizModal` (canvas QR rendered for valid ID, warning for invalid ID) and `QBankImporter` (file upload, CSV/JSON template, backend error rendering).
  - Run `npm run build` and `npx vitest run` in `client/`, plus `npm run test:quiz:parser` in `server/`.
