const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DAY_LABELS = {
  Monday: "Monday",
  Tuesday: "Tuesday",
  Wednesday: "Wednesday",
  Thursday: "Thursday",
  Friday: "Friday",
  Saturday: "Saturday",
  Sunday: "Sunday",
};

const tableBody = document.querySelector("#hoursTable");
const fileInput = document.querySelector("#rosterFile");
const selectedFilesText = document.querySelector("#selectedFilesText");
const analyzeButton = document.querySelector("#analyzeButton");
const status = document.querySelector("#status");
const closePanel = document.querySelector("#closePanel");
const closeFields = document.querySelector("#closeFields");
const continueButton = document.querySelector("#continueButton");
const dropZone = document.querySelector("#dropZone");
const uploadIconButton = document.querySelector("#uploadIconButton");
const employeeNameInput = document.querySelector("#employeeName");
const employeeAvatar = document.querySelector("#employeeAvatar");

const state = Object.fromEntries(DAYS.map((day) => [day, { hours: 0, breakMinutes: 0 }]));
let pendingShifts = null;

employeeNameInput.addEventListener("input", () => {
  const name = employeeNameInput.value.trim();
  employeeAvatar.textContent = name ? [...name][0].toLocaleUpperCase() : "?";
});

function openFilePicker() {
  fileInput.click();
}

uploadIconButton.addEventListener("click", openFilePicker);

dropZone.addEventListener("click", (event) => {
  if (event.target.closest("button")) return;
  openFilePicker();
});

function normalizeTime(value) {
  if (typeof value !== "string") return "";
  if (/^[Cc]$/.test(value)) return "";
  if (/^\d{1,2}\.\d{1,2}$/.test(value)) {
    const [hour, decimalMinute] = value.split(".");
    const minute = decimalMinute.length === 1 ? `${decimalMinute}0` : decimalMinute;
    return `${hour.padStart(2, "0")}:${minute}`;
  }
  return value;
}

function minutesBetween(start, end) {
  const [startHour, startMinute] = normalizeTime(start).split(":").map(Number);
  const [endHour, endMinute] = normalizeTime(end).split(":").map(Number);
  if (![startHour, startMinute, endHour, endMinute].every(Number.isFinite)) return 0;
  let minutes = endHour * 60 + endMinute - (startHour * 60 + startMinute);
  if (minutes < 0) minutes += 24 * 60;
  return minutes;
}

function formatDuration(minutes) {
  const safeMinutes = Math.max(0, Math.round(minutes));
  return `${Math.floor(safeMinutes / 60)}h ${String(safeMinutes % 60).padStart(2, "0")}m`;
}

function renderTable() {
  tableBody.innerHTML = "";
  DAYS.forEach((day) => {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${DAY_LABELS[day]}</td>
      <td><input class="hours-input" type="number" min="0" step="0.01" value="${(state[day].hours / 60).toFixed(2)}" aria-label="Hours for ${DAY_LABELS[day]}" /></td>
      <td><input class="break-input" type="number" min="0" step="1" value="${state[day].breakMinutes}" aria-label="Break for ${DAY_LABELS[day]}" /></td>
    `;
    const hoursInput = row.querySelector(".hours-input");
    const breakInput = row.querySelector(".break-input");
    hoursInput.addEventListener("input", () => {
      state[day].hours = Math.max(0, Number(hoursInput.value) || 0) * 60;
      updateTotals();
    });
    breakInput.addEventListener("input", () => {
      state[day].breakMinutes = Math.max(0, Number(breakInput.value) || 0);
      updateTotals();
    });
    tableBody.appendChild(row);
  });
}

function updateTotals() {
  const totalMinutes = DAYS.reduce((sum, day) => sum + state[day].hours, 0);
  const breakMinutes = DAYS.reduce((sum, day) => sum + state[day].breakMinutes, 0);
  document.querySelector("#totalHours").textContent = formatDuration(totalMinutes);
  document.querySelector("#totalBreak").textContent = formatDuration(breakMinutes);
  document.querySelector("#netHours").textContent = formatDuration(totalMinutes - breakMinutes);
}

fileInput.addEventListener("change", () => {
  analyzeButton.disabled = !fileInput.files.length;
  const files = Array.from(fileInput.files);
  if (!files.length) {
    selectedFilesText.textContent = "No files selected";
  } else if (files.length === 1) {
    selectedFilesText.textContent = files[0].name;
  } else {
    selectedFilesText.textContent = `${files.length} files selected`;
  }
});

["dragenter", "dragover"].forEach((eventName) => {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add("dragover");
  });
});

["dragleave", "drop"].forEach((eventName) => {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragover");
  });
});

dropZone.addEventListener("drop", (event) => {
  const files = Array.from(event.dataTransfer.files).filter((file) =>
    /^image\/(png|jpeg|webp|gif)$/.test(file.type),
  );
  if (!files.length) {
    status.textContent = "Choose PNG, JPEG, WEBP, or GIF images.";
    return;
  }
  const transfer = new DataTransfer();
  files.forEach((file) => transfer.items.add(file));
  fileInput.files = transfer.files;
  fileInput.dispatchEvent(new Event("change"));
});

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

async function analyzeRoster() {
  const files = Array.from(fileInput.files);
  if (!files.length) return;
  const employeeName = employeeNameInput.value.trim();
  if (!employeeName) {
    status.textContent = "Enter the employee name shown on the rota.";
    employeeNameInput.focus();
    return;
  }

  analyzeButton.disabled = true;
  status.textContent = `Checking ${files.length === 1 ? "the rota page" : `${files.length} rota pages`} for ${employeeName}…`;

  try {
    const images = await Promise.all(
      files.map(async (file) => {
        const dataUrl = await readFileAsDataUrl(file);
        return { image: dataUrl.split(",")[1], mimeType: file.type };
      }),
    );

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ images, employeeName }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const result = await response.json();
    if (!response.ok) {
      const providerDetail = result.details ? ` ${result.details.slice(0, 180)}` : "";
      throw new Error(`${result.error || "Analysis failed."}${providerDetail}`);
    }

    pendingShifts = Array.isArray(result.shifts) ? result.shifts : [];
    const closeShifts = pendingShifts.filter((shift) => /^c(?:lose)?$/i.test(shift.end || ""));
    if (closeShifts.length) {
      showCloseFields(closeShifts);
      status.textContent = "Enter the exact closing time for shifts marked C.";
      analyzeButton.disabled = false;
      return;
    }
    applyShifts(pendingShifts);
    status.textContent =
      result.notes ||
      `${pendingShifts.length} shift(s) found. Review the values before use.`;
  } catch (error) {
    const message =
      error.name === "AbortError" ? "Timeout: analysis exceeded 10 minutes." : error.message;
    status.textContent = message;
  } finally {
    analyzeButton.disabled = false;
  }
}

function showCloseFields(closeShifts) {
  closeFields.innerHTML = "";
  const dayCounts = {};
  closeShifts.forEach((shift, index) => {
    shift.wasClose = true;
    dayCounts[shift.day] = (dayCounts[shift.day] || 0) + 1;
    const occurrence = dayCounts[shift.day] > 1 ? ` (shift ${dayCounts[shift.day]})` : "";
    const dateLabel = shift.date ? ` — ${shift.date}` : "";
    const field = document.createElement("label");
    field.className = "close-field";
    field.innerHTML = `<span>${DAY_LABELS[shift.day] || shift.day}${occurrence}${dateLabel} — start ${shift.start}</span><input id="close-${index}" type="time" required />`;
    closeFields.appendChild(field);
  });
  closePanel.hidden = false;
  continueButton.disabled = false;
  closeFields
    .querySelectorAll("input")
    .forEach((input) => input.addEventListener("input", validateCloseFields));
  validateCloseFields();
}

function validateCloseFields() {
  continueButton.disabled = Array.from(closeFields.querySelectorAll("input")).some(
    (input) => !input.value,
  );
}

function applyShifts(shifts) {
  DAYS.forEach((day) => {
    state[day].hours = 0;
  });
  shifts.forEach((shift) => {
    if (!DAYS.includes(shift.day) || !shift.start || !shift.end) return;
    state[shift.day].hours += minutesBetween(shift.start, shift.end);
  });
  renderTable();
  updateTotals();
  closePanel.hidden = true;
}

analyzeButton.addEventListener("click", analyzeRoster);

continueButton.addEventListener("click", () => {
  if (!pendingShifts) return;
  const closeShifts = pendingShifts.filter((shift) => /^c(?:lose)?$/i.test(shift.end || ""));
  const inputs = Array.from(closeFields.querySelectorAll("input"));
  closeShifts.forEach((shift, index) => {
    shift.end = inputs[index].value;
  });
  applyShifts(pendingShifts);
  status.textContent = "Closing times applied. Review the values before use.";
});

renderTable();
updateTotals();
