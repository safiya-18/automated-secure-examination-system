# Phase 08: Real QR Code Dispatch & QBank File Import System — Context

**Date:** 2026-12-03
**Status:** Discussed & Locked

## Decisions
1. **Real Scannable QR Code (`ShareQuizModal.jsx`)**
   - Replace the simulated 5x5 CSS grid in `ShareQuizModal.jsx` with a real scannable QR code rendered via `qrcode.react` (`QRCodeCanvas`).
   - Encode the exact `examUrl` (`${window.location.origin}/attend/${quiz._id}`) when `quiz._id` is a valid 24-hex MongoDB ObjectId.
   - Provide a **Download QR PNG** button so faculty can save/embed the QR code in slides or handouts.
   - Preserve the existing offline/unsynced warning when `quiz._id` is not a valid MongoDB ID (and do not render a misleading QR code for invalid IDs).

2. **Proper QBank File Import System (`QuizEditor.jsx` & `QuestionBank.jsx`)**
   - Use the backend's existing RFC-4180 CSV & JSON parser (`POST /api/faculty/quizzes/:quizId/questions/bulk` via `{ csv: rawCsvText }` or `{ questions: [...] }`) instead of naive client-side `line.split(',')`.
   - Support `.csv` and `.json` file upload (drag-and-drop zone + file picker) in both:
     - **Quiz Editor -> Tab 3 (`Bulk Import`)**
     - **Faculty Question Bank (`/faculty/questions`)** via an **Import QBank File** modal where the faculty selects a target quiz (Draft/Published without attempts).
   - Provide downloadable `.csv` and `.json` sample templates aligned with `server/src/utils/questionCsvParser.js` (`QuestionText,QuestionType,OptionA,OptionB,OptionC,OptionD,CorrectOptionId,Marks` and `questionText`/`questionType`/`options[].optionId`/`correctOptionId`/`marks`).
   - Display structured row-level validation errors returned by the backend (`errors: [{ row, field, message }]`) cleanly in the UI.
