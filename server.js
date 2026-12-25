const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { ChatOpenAI } = require("@langchain/openai");
const { ChatGoogleGenerativeAI } = require("@langchain/google-genai");
const { HumanMessage } = require("@langchain/core/messages");
const sharp = require("sharp");
const { recognize } = require("tesseract.js");
const { z } = require("zod");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(path.join(__dirname, ".env"));

function normalizeRosterTime(value) {
  if (value == null) return value;
  const normalized = String(value).trim().replace(/[\s)]+$/g, "");
  if (/^c(?:lose)?$/i.test(normalized)) return "C";
  if (/^([01]?\d|2[0-3]):[0-5]\d$/.test(normalized)) {
    const [hour, minute] = normalized.split(":");
    return `${hour.padStart(2, "0")}:${minute}`;
  }
  const decimal = normalized.match(/^([01]?\d|2[0-3])\.(\d{1,2})$/);
  if (decimal) {
    const digits = decimal[2].length === 1 ? `${decimal[2]}0` : decimal[2];
    return `${decimal[1].padStart(2, "0")}:${digits}`;
  }
  return normalized;
}

const rosterTime = z.preprocess(normalizeRosterTime, z.union([
  z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  z.literal("C"),
]));

const rosterSchema = z.object({
  shifts: z.array(z.object({
    day: z.enum(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]),
    start: rosterTime,
    end: z.union([rosterTime, z.null()]),
    hoursWorked: z.union([z.number(), z.string()]).optional(),
  })),
  notes: z.string().default(""),
});

async function preprocessImage(image) {
  const input = Buffer.from(image, "base64");
  const metadata = await sharp(input).metadata();
  const width = metadata.width || 2200;
  const height = metadata.height || 2200;
  const maxSide = 2200;
  const scale = Math.min(1, maxSide / Math.max(width, height));

  let pipeline = sharp(input).rotate();
  if (scale < 1) {
    pipeline = pipeline.resize(Math.round(width * scale), Math.round(height * scale), { fit: "inside" });
  }
  return pipeline
    .grayscale()
    .normalise()
    .sharpen()
    .jpeg({ quality: 92 })
    .toBuffer();
}

async function extractOcrText(imageBuffer) {
  const result = await recognize(imageBuffer, "eng");
  return (result.data?.text || "").replace(/[ \t]+\n/g, "\n").trim();
}

function extractJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("JSON not found in the AI response.");
  return JSON.parse(text.slice(start, end + 1));
}

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");

function openLocalhost(url) {
  let command;
  let args;
  if (process.platform === "win32") {
    command = "rundll32.exe";
    args = ["url.dll,FileProtocolHandler", url];
  } else if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else {
    command = "xdg-open";
    args = [url];
  }

  const browser = spawn(command, args, { detached: true, stdio: "ignore" });
  browser.on("error", (error) => console.error(`[server] Could not open the browser: ${error.message}`));
  browser.unref();
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

function sendJson(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function serveStatic(request, response) {
  const pathname = new URL(request.url, "http://localhost").pathname;
  const requested = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(PUBLIC_DIR, `.${requested}`);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    response.writeHead(200, { "Content-Type": MIME_TYPES[path.extname(filePath)] || "application/octet-stream" });
    response.end(data);
  });
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 100 * 1024 * 1024) {
        reject(new Error("The image set exceeds the 100 MB limit."));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("Invalid JSON."));
      }
    });
    request.on("error", reject);
  });
}

async function analyzeRoster(request, response) {
  console.log("[server] /api/analyze recebido");
  const provider = (process.env.AI_PROVIDER || "openrouter").toLowerCase();
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  const nvidiaKey = process.env.NVIDIA_API_KEY;
  const googleKey = process.env.GOOGLE_API_KEY;
  const providerConfigured = provider === "google"
    ? googleKey && !googleKey.includes("SUA_CHAVE")
    : provider === "openrouter"
      ? openRouterKey && openRouterKey !== "SUA_CHAVE_OPENROUTER_AQUI"
      : nvidiaKey && nvidiaKey !== "SUA_CHAVE_NVIDIA_AQUI";
  if (!providerConfigured) {
    sendJson(response, 503, {
      error: `${provider === "google" ? "GOOGLE_API_KEY" : provider === "openrouter" ? "OPENROUTER_API_KEY" : "NVIDIA_API_KEY"} is not configured.`,
      instructions: "Configure the key in .env and restart the server.",
    });
    return;
  }

  try {
    const payload = await readJson(request);
    const { employeeName = "Joao" } = payload;
    const images = Array.isArray(payload.images)
      ? payload.images
      : (payload.image && payload.mimeType ? [{ image: payload.image, mimeType: payload.mimeType }] : []);
    if (!images.length || images.some(({ image, mimeType }) =>
      !image || typeof image !== "string" || !/^image\/(png|jpeg|webp|gif)$/.test(mimeType || "")
    )) {
      sendJson(response, 400, { error: "Send one or more valid PNG, JPEG, WEBP, or GIF images." });
      return;
    }

    const instructionsPath = path.join(__dirname, "ai-instructions.txt");
    const instructionsTemplate = fs.readFileSync(instructionsPath, "utf8");
    const processedImages = [];
    const ocrTexts = [];
    for (const [index, { image, mimeType }] of images.entries()) {
      console.log(`[server] preprocessing image ${index + 1}/${images.length}`);
      const processed = await preprocessImage(image);
      processedImages.push(processed);
      console.log(`[server] running OCR for image ${index + 1}/${images.length}`);
      ocrTexts.push(`Image ${index + 1}:\n${await extractOcrText(processed)}`);
    }
    console.log("[server] OCR complete; calling LangChain");

    const prompt = [
      instructionsTemplate.replaceAll("{{employeeName}}", employeeName),
      "",
      "OCR text extracted from the images (it may contain errors; use the images to validate):",
      ocrTexts.join("\n\n").slice(0, 12000),
    ].join("\n");

    const model = provider === "google"
      ? new ChatGoogleGenerativeAI({
          model: process.env.GOOGLE_MODEL || "gemini-3.5-flash-lite",
          apiKey: googleKey,
          temperature: 0.2,
          maxOutputTokens: 8192,
        })
      : (() => {
          const modelConfig = provider === "openrouter"
            ? {
                model: process.env.OPENROUTER_MODEL || "google/gemma-4-26b-a4b-it:free",
                apiKey: openRouterKey,
                baseURL: "https://openrouter.ai/api/v1",
              }
            : {
                model: process.env.NVIDIA_MODEL || "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
                apiKey: nvidiaKey,
                baseURL: "https://integrate.api.nvidia.com/v1",
              };
          return new ChatOpenAI({
            model: modelConfig.model,
            apiKey: modelConfig.apiKey,
            temperature: 0.2,
            maxTokens: 8192,
            configuration: { baseURL: modelConfig.baseURL },
          });
        })();

    const message = new HumanMessage({
      content: [
        { type: "text", text: prompt },
        ...processedImages.map((image) => ({
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${image.toString("base64")}` },
        })),
      ],
    });

    let completion;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        completion = await model.invoke([message]);
        console.log("[server] LangChain respondeu");
        break;
      } catch (error) {
        if (error?.status !== 503 || attempt === 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
      }
    }

    const content = typeof completion?.content === "string"
      ? completion.content
      : Array.isArray(completion?.content)
        ? completion.content.map((part) => typeof part === "string" ? part : part.text || "").join("")
        : "";
    if (!content) {
      sendJson(response, 502, { error: "The API did not return an analysis." });
      return;
    }

    try {
      const parsed = rosterSchema.parse(extractJson(content));
      sendJson(response, 200, parsed);
    } catch (error) {
      sendJson(response, 502, {
        error: "The AI response was not valid JSON or did not match the expected format.",
        details: `${error.message}\n${content.slice(0, 500)}`,
      });
    }
  } catch (error) {
    sendJson(response, error?.status ? 502 : 400, {
      error: error?.status ? "Failed to query the vision API." : (error.message || "Could not analyze the image."),
      status: error?.status,
      details: error?.message?.slice(0, 500),
    });
  }
}

const server = http.createServer((request, response) => {
  if (request.method === "POST" && new URL(request.url, "http://localhost").pathname === "/api/analyze") {
    analyzeRoster(request, response);
    return;
  }
  if (request.method === "GET") {
    serveStatic(request, response);
    return;
  }
  response.writeHead(405);
  response.end("Method not allowed");
});

server.listen(PORT, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`App available at ${url}`);
  openLocalhost(url);
  const provider = (process.env.AI_PROVIDER || "openrouter").toLowerCase();
  if (provider === "google") {
    if (!process.env.GOOGLE_API_KEY || process.env.GOOGLE_API_KEY.includes("SUA_CHAVE")) {
      console.log("Warning: GOOGLE_API_KEY is not configured.");
    }
  } else if (provider === "openrouter") {
    if (!process.env.OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY.includes("SUA_CHAVE")) {
      console.log("Warning: OPENROUTER_API_KEY is not configured.");
    }
  } else if (provider === "nvidia" && (!process.env.NVIDIA_API_KEY || process.env.NVIDIA_API_KEY.includes("SUA_CHAVE"))) {
    console.log("Warning: NVIDIA_API_KEY is not configured.");
  }
});
