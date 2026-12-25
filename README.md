# Weekly Roster Hours Calculator

A Node.js web application for extracting staff shifts from roster images, calculating daily and weekly worked hours, and allowing manual review of the results.

## Overview

The application accepts one or more roster images, preprocesses them, performs auxiliary OCR, sends the images and OCR text to Google Gemini, and validates the response before populating the weekly table.

The browser can open in multiple close-time prompts when the AI finds `C` (close) entries. The user supplies the exact closing time for each occurrence before the hours are calculated.

## Project Structure

```text
somatorio/
├── public/
│   ├── index.html   # Page structure and close-time prompt container
│   ├── app.js       # Browser state, upload flow, prompts, and hour calculations
│   └── styles.css   # Application styles
├── server.js        # HTTP server, environment loading, image processing, OCR, AI calls
├── ai-instructions.txt # Prompt template used to extract shifts for the configured employee
├── package.json     # npm scripts and runtime dependencies
├── package-lock.json
├── .env.example     # Environment variable template
├── .env             # Local configuration; ignored by Git
└── .gitignore
```

### Main files

- `server.js`
  - Starts the static HTTP server and listens on `PORT` (default: `3000`).
  - Loads `.env` values.
  - Preprocesses uploaded images with Sharp.
  - Uses Tesseract OCR as auxiliary text.
  - Calls Google Gemini through LangChain.
  - Validates AI JSON responses with Zod.
  - Opens `http://localhost:<PORT>` in the default browser at startup.
- `public/app.js`
  - Reads one or more selected images and sends them to `/api/analyze`.
  - Maintains the hours and break minutes for each weekday.
  - Detects AI entries represented as `C`.
  - Presents a separate close-time field for every `C` occurrence, including when multiple images contain entries for the same or different weekdays.
  - Calculates worked durations from start and end times.
  - Supports overnight shifts when the end time is earlier than the start time.
- `public/index.html`
  - Defines the upload controls, close-time panel, weekly hours table, and totals.
- `public/styles.css`
  - Contains layout and responsive styling.
- `ai-instructions.txt`
  - Contains the AI prompt template.
  - `{{employeeName}}` is replaced by the employee name sent by the browser.

## Requirements

- Node.js and npm.
- A valid Google API key.
- Internet access is required for the Google Gemini API.
- Tesseract may download OCR language data on first use.

## Installation

```powershell
npm install
```

Create `.env` from [.env.example](.env.example):

```powershell
Copy-Item .env.example .env
```

## Configuration

```dotenv
AI_PROVIDER=google
GOOGLE_API_KEY=YOUR_GOOGLE_API_KEY
GOOGLE_MODEL=gemini-3.5-flash-lite
```

Optional:

```dotenv
PORT=3000
```

Do not commit real API keys. `.env` is ignored by Git.

## Running

```powershell
npm start
```

The server starts at `http://localhost:3000` by default and attempts to open that address in the default browser.

## Processing Flow

1. The browser accepts multiple roster images and uploads them to `POST /api/analyze`.
2. The server decodes and validates the image payload.
3. Each image is rotated, resized, converted to grayscale, normalized, sharpened, and encoded as JPEG.
4. Tesseract extracts auxiliary English OCR text.
5. The server combines `ai-instructions.txt`, employee name, OCR text, and processed images in a LangChain request.
6. Google Gemini returns a JSON response.
7. Zod normalizes roster times and validates the response shape.
8. The browser maps shifts to weekdays.
9. If the response contains `C` end values, the browser asks for an exact closing time for every occurrence.
10. After confirmation, worked minutes are calculated from start and end times and displayed in the weekly table.

## Roster Time Handling

- Clock times are normalized to `HH:mm`.
- Decimal roster notation such as `9.3` is treated as `09:30`.
- `C` or close is preserved as a close marker until the user provides an exact closing time.
- When the end time is earlier than the start time, the shift is treated as an overnight shift and the next-day crossing is applied.
- Break minutes are entered separately and subtracted from the weekly total.

## API

### `POST /api/analyze`

Request JSON:

```json
{
  "employeeName": "Joao",
  "images": [
    {
      "image": "BASE64_IMAGE_DATA",
      "mimeType": "image/jpeg"
    }
  ]
}
```

Success response:

```json
{
  "shifts": [
    {
      "day": "Monday",
      "start": "09:00",
      "end": "17:30"
    }
  ],
  "notes": ""
}
```

The server may return `C` as an end value. The browser handles user confirmation for close times before applying shifts.

## Dependencies

- `@langchain/core`, `@langchain/google-genai`: Google Gemini/LangChain integrations.
- `sharp`: image preprocessing.
- `tesseract.js`: auxiliary OCR.
- `zod`: response normalization and validation.

## Notes

- AI extraction may require manual review.
- OCR language data can require an initial download.
- API keys should be kept on the server and must not be embedded in browser code.
