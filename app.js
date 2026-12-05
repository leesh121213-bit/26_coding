"use strict";

const STORAGE_KEY = "oneul-gongbu-data-v1";
const SUBJECT_MATERIAL_DB = "oneul-gongbu-materials";
const SUBJECT_MATERIAL_STORE = "materials";
const MAX_SUBJECT_MATERIAL_SIZE = 25 * 1024 * 1024;
const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"];
const SUGGESTIONS = {
  피곤함: [
    "물 한 잔 마시고 5분만 가볍게 시작해 보세요.",
    "오늘 할 일 중 가장 작은 것 하나만 골라 보세요."
  ],
  귀찮음: [
    "책상에 앉아 첫 문제만 펼쳐 보세요.",
    "타이머를 5분으로 맞추고 시작해 보세요."
  ],
  막막함: [
    "할 일을 5분짜리 첫 단계로 나눠 보세요.",
    "무엇을 모르는지 한 문장으로 적어 보세요."
  ],
  기타: [
    "지금 할 수 있는 가장 작은 행동 하나를 정해 보세요.",
    "딱 5분만 시작하고 계속할지는 그때 결정해 보세요."
  ]
};

const elements = {
  status: document.querySelector("#status-message"),
  scheduleDialog: document.querySelector("#schedule-dialog"),
  scheduleManagementDialog: document.querySelector("#schedule-management-dialog"),
  scheduleForm: document.querySelector("#schedule-form"),
  scheduleError: document.querySelector("#schedule-form-error"),
  attendanceDialog: document.querySelector("#attendance-dialog"),
  attendanceForm: document.querySelector("#attendance-form"),
  attendanceError: document.querySelector("#attendance-form-error"),
  studyForm: document.querySelector("#study-form"),
  subjectGoalForm: document.querySelector("#subject-goal-form"),
  reasonForm: document.querySelector("#reason-form"),
  deadlineForm: document.querySelector("#deadline-form"),
  deadlineError: document.querySelector("#deadline-form-error")
};

let data;
let selectedWeekday = WEEKDAYS[(new Date().getDay() + 6) % 7];
let editingScheduleId = null;
let attendanceScheduleId = null;
let subjectMaterialDatabasePromise = null;
let subjectMaterialObjectUrls = [];
let pendingSubjectMaterials = [];
let editingStudyId = null;
let editingSubjectGoal = null;
let editingReasonIndex = null;
let editingDeadlineId = null;
let installPrompt = null;
let statusTimer = null;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(`${value}T12:00:00`);
  return !Number.isNaN(parsed.getTime()) &&
    parsed.getFullYear() === year &&
    parsed.getMonth() === month - 1 &&
    parsed.getDate() === day;
}

function validTime(value) {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return false;
  return true;
}

function validDateTimeLocal(value) {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(value) &&
    validDate(value.slice(0, 10));
}

function sessionMinutes(start, end) {
  const startDate = new Date(start.replace(" ", "T"));
  const endDate = new Date(end.replace(" ", "T"));
  return Math.floor((endDate.getTime() - startDate.getTime()) / 60000);
}

function validateData(value) {
  if (!isObject(value) || !["schedule", "study_sessions", "procrastination"].every(
    (key) => Array.isArray(value[key])
  )) {
    throw new Error("JSON 구조가 올바르지 않습니다. 시간표와 기록 목록을 확인해 주세요.");
  }
  const attendance = value.attendance === undefined ? [] : value.attendance;
  if (!Array.isArray(attendance)) {
    throw new Error("출결 기록 데이터 형식이 올바르지 않습니다.");
  }
  const deadlines = value.deadlines === undefined ? [] : value.deadlines;
  if (!Array.isArray(deadlines)) {
    throw new Error("데드라인 데이터 형식이 올바르지 않습니다.");
  }
  const subjectGoals = value.subject_goals === undefined ? [] : value.subject_goals;
  if (!Array.isArray(subjectGoals)) {
    throw new Error("과목별 주간 목표 데이터 형식이 올바르지 않습니다.");
  }
  for (const item of value.schedule) {
    if (
      !isObject(item) ||
      !Number.isInteger(item.id) ||
      typeof item.subject !== "string" ||
      (item.location !== undefined && typeof item.location !== "string") ||
      !WEEKDAYS.includes(item.weekday) ||
      !validTime(item.start) ||
      !validTime(item.end) ||
      item.start >= item.end
    ) {
      throw new Error("시간표 데이터 형식이 올바르지 않습니다.");
    }
  }
  for (const item of value.study_sessions) {
    const minutes = isObject(item) ? sessionMinutes(item.start, item.end) : 0;
    if (
      !isObject(item) ||
      !Number.isInteger(item.id) ||
      typeof item.subject !== "string" ||
      typeof item.start !== "string" ||
      typeof item.end !== "string" ||
      !Number.isFinite(minutes) ||
      !Number.isInteger(item.session_minutes) ||
      !Number.isInteger(item.focused_minutes) ||
      item.session_minutes <= 0 ||
      item.session_minutes !== minutes ||
      item.focused_minutes < 0 ||
      item.focused_minutes > item.session_minutes ||
      typeof item.density !== "number" ||
      Math.abs(item.density - density(item.focused_minutes, item.session_minutes)) > 0.11
    ) {
      throw new Error("공부 기록 데이터 형식이 올바르지 않습니다.");
    }
  }
  for (const item of value.procrastination) {
    if (
      !isObject(item) ||
      !validDate(item.date) ||
      typeof item.task !== "string" ||
      typeof item.reason !== "string" ||
      !item.reason.trim()
    ) {
      throw new Error("미루기 기록 데이터 형식이 올바르지 않습니다.");
    }
  }
  const attendanceKeys = new Set();
  for (const item of attendance) {
    if (
      !isObject(item) ||
      !Number.isInteger(item.id) ||
      !Number.isInteger(item.schedule_id) ||
      !validDate(item.date) ||
      typeof item.subject !== "string" ||
      !item.subject.trim() ||
      !["present", "late", "absent"].includes(item.status)
    ) {
      throw new Error("출결 기록 데이터 형식이 올바르지 않습니다.");
    }
    const key = `${item.schedule_id}:${item.date}`;
    if (attendanceKeys.has(key)) {
      throw new Error("같은 수업 날짜의 출결 기록이 중복되어 있습니다.");
    }
    attendanceKeys.add(key);
  }
  const deadlineIds = new Set();
  for (const item of deadlines) {
    if (
      !isObject(item) ||
      !Number.isInteger(item.id) ||
      deadlineIds.has(item.id) ||
      typeof item.task !== "string" ||
      !item.task.trim() ||
      typeof item.subject !== "string" ||
      !validDateTimeLocal(item.due) ||
      (item.start !== undefined &&
        (!validDateTimeLocal(item.start) || item.start >= item.due)) ||
      !["normal", "high"].includes(item.priority) ||
      typeof item.completed !== "boolean"
    ) {
      throw new Error("데드라인 데이터 형식이 올바르지 않습니다.");
    }
    deadlineIds.add(item.id);
  }
  const goalSubjects = new Set();
  for (const goal of subjectGoals) {
    if (
      !isObject(goal) ||
      typeof goal.subject !== "string" ||
      !goal.subject.trim() ||
      goal.subject !== goal.subject.trim() ||
      goalSubjects.has(goal.subject) ||
      !Number.isInteger(goal.weekly_minutes) ||
      goal.weekly_minutes < 30 ||
      goal.weekly_minutes > 10080
    ) {
      throw new Error("과목별 주간 목표 데이터 형식이 올바르지 않습니다.");
    }
    goalSubjects.add(goal.subject);
  }
  return {
    schedule: value.schedule,
    study_sessions: value.study_sessions,
    procrastination: value.procrastination,
    attendance,
    deadlines,
    subject_goals: subjectGoals
  };
}

function loadData() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === null) return emptyData();
  try {
    return validateData(JSON.parse(saved));
  } catch (error) {
    throw new Error(`저장된 기록을 읽을 수 없습니다. 기존 데이터는 변경하지 않았어요. ${error.message}`);
  }
}

function emptyData() {
  return {
    schedule: [],
    study_sessions: [],
    procrastination: [],
    attendance: [],
    deadlines: [],
    subject_goals: []
  };
}

function saveData() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch (error) {
    showStatus(`기기에 저장하지 못했습니다. 저장 공간을 확인해 주세요. (${error.message})`, "error");
    return false;
  }
}

function density(focused, total) {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.round(Math.max(0, Math.min(100, focused / total * 100)) * 10) / 10;
}

function nextId(items) {
  return Math.max(0, ...items.map((item) => item.id || 0)) + 1;
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function showStatus(message, kind = "success") {
  window.clearTimeout(statusTimer);
  elements.status.textContent = message;
  elements.status.className = `status-message is-${kind}`;
  elements.status.hidden = false;
  statusTimer = window.setTimeout(() => { elements.status.hidden = true; }, 4500);
}

function todayString() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function localDateTimeInput(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function formatMinutes(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours ? `${hours}시간 ${remainder}분` : `${remainder}분`;
}

function activateTab(tabName) {
  document.querySelectorAll(".tab-button").forEach((button) => {
    const active = button.dataset.tab === tabName;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const active = panel.dataset.panel === tabName;
    panel.classList.toggle("is-visible", active);
    panel.hidden = !active;
  });
  if (tabName === "schedule") renderSchedule();
  if (tabName === "study") renderStudy();
  if (tabName === "reasons") renderReasons();
  if (tabName === "deadlines") renderDeadlines();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderHome() {
  const today = todayString();
  const sessions = data.study_sessions.filter((item) => item.start.slice(0, 10) === today);
  const focused = sessions.reduce((sum, item) => sum + item.focused_minutes, 0);
  const total = sessions.reduce((sum, item) => sum + item.session_minutes, 0);
  document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("ko-KR", {
    year: "numeric", month: "long", day: "numeric", weekday: "long"
  }).format(new Date());
  document.querySelector("#today-focused").innerHTML = `${focused}<span>분</span>`;
  document.querySelector("#today-density").innerHTML = `${sessions.length ? density(focused, total).toFixed(1) : "—"}<span>${sessions.length ? "%" : ""}</span>`;
  document.querySelector("#today-session-count").textContent = sessions.length
    ? `${sessions.length}개의 공부 세션`
    : "아직 기록이 없어요";
  const todayWeekday = WEEKDAYS[(new Date().getDay() + 6) % 7];
  const schedule = data.schedule
    .filter((item) => item.weekday === todayWeekday)
    .sort((a, b) => a.start.localeCompare(b.start));
  document.querySelector("#home-schedule").innerHTML = schedule.length
    ? schedule.map((item) => `
      <div class="home-schedule-item">
        <span class="time-pill">${escapeHTML(item.start)}–${escapeHTML(item.end)}</span>
        <span class="home-schedule-details">
          <strong>${escapeHTML(item.subject)}</strong>
          ${item.location ? `<small>${escapeHTML(item.location)}</small>` : ""}
        </span>
      </div>`).join("")
    : '<p class="list-empty">오늘 등록된 일정이 없어요.</p>';
  const upcoming = getActiveDeadlines();
  const featuredStatus = upcoming.length ? deadlineProgress(upcoming[0]) : "";
  const spotlightCard = document.querySelector(".deadline-spotlight-card");
  spotlightCard.classList.toggle("is-warning", featuredStatus === "warning");
  spotlightCard.classList.toggle("is-overdue", featuredStatus === "overdue");
  document.querySelector("#home-featured-deadline").innerHTML = upcoming.length
    ? renderFeaturedDeadline(upcoming[0])
    : `<div class="featured-deadline-empty">
        <p>등록된 데드라인이 없어요. 중요한 기한을 정해 보세요.</p>
        <button class="button button-primary" type="button" data-open-tab="deadlines">데드라인 추가</button>
      </div>`;
  const remaining = upcoming.slice(1, 4);
  document.querySelector("#home-upcoming-card").hidden = remaining.length === 0;
  document.querySelector("#home-deadlines").innerHTML = remaining
    .map((item) => renderHomeDeadline(item))
    .join("");
}

function getActiveDeadlines() {
  return data.deadlines
    .filter((item) => !item.completed)
    .sort((a, b) => a.due.localeCompare(b.due));
}

function deadlineDaysRemaining(due) {
  const dueDate = due.slice(0, 10);
  const today = todayString();
  const [dueYear, dueMonth, dueDay] = dueDate.split("-").map(Number);
  const [todayYear, todayMonth, todayDay] = today.split("-").map(Number);
  return Math.round(
    (Date.UTC(dueYear, dueMonth - 1, dueDay) -
      Date.UTC(todayYear, todayMonth - 1, todayDay)) / 86400000
  );
}

function deadlineRelativeLabel(item) {
  if (new Date(item.due).getTime() < Date.now()) return "기한 지남";
  const days = deadlineDaysRemaining(item.due);
  if (days === 0) return "오늘";
  if (days === 1) return "내일";
  return `D-${days}`;
}

function formatDeadlineDate(due) {
  const [date, time] = due.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hours, minutes] = time.split(":").map(Number);
  return new Intl.DateTimeFormat("ko-KR", {
    month: "long",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(year, month - 1, day, hours, minutes));
}

function deadlineProgress(item) {
  const now = Date.now();
  const due = new Date(item.due).getTime();
  if (now >= due) return "overdue";
  if (!item.start) return "unset";
  const start = new Date(item.start).getTime();
  if (now < start) return "upcoming";
  return (now - start) / (due - start) >= 2 / 3 ? "warning" : "normal";
}

function deadlineProgressPercent(item) {
  if (!item.start) return null;
  const start = new Date(item.start).getTime();
  const due = new Date(item.due).getTime();
  return Math.round(Math.max(0, Math.min(1, (Date.now() - start) / (due - start))) * 100);
}

function renderFeaturedDeadline(item) {
  const status = deadlineProgress(item);
  const statusLabel = status === "overdue"
    ? "기한이 지났어요"
    : status === "warning"
      ? "기한이 얼마 남지 않았어요"
      : status === "unset"
        ? "기간 설정 필요"
        : status === "upcoming"
          ? "시작 전"
          : "진행 중";
  const days = deadlineDaysRemaining(item.due);
  const countdown = status === "overdue"
    ? "지남"
    : days === 0
      ? "D-DAY"
      : `D-${days}`;
  const progress = deadlineProgressPercent(item);
  const progressContent = progress === null
    ? `<div class="featured-deadline-progress"><span>${status === "overdue" ? "기한이 지났어요" : "기간 시작을 설정하면 진행률을 표시해요."}</span></div>`
    : `<div class="featured-deadline-progress">
        <div class="featured-progress-track" role="progressbar" aria-label="기간 진행률 ${progress}%" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}">
          <div class="featured-progress-fill" style="width:${progress}%"></div>
        </div>
        <span>${status === "warning" ? statusLabel : `${progress}% 진행`}</span>
      </div>`;
  return `
    <div class="featured-deadline ${status === "warning" ? "is-warning" : ""} ${status === "overdue" ? "is-overdue" : ""}">
      <div class="featured-deadline-content">
        <strong class="featured-deadline-countdown">${escapeHTML(countdown)}</strong>
        <div class="featured-deadline-copy">
          <span class="featured-deadline-status">${escapeHTML(statusLabel)}</span>
          <h3>${escapeHTML(item.task)}</h3>
          <p>${item.subject ? `${escapeHTML(item.subject)} · ` : ""}마감 ${escapeHTML(formatDeadlineDate(item.due))}</p>
        </div>
        <div class="featured-deadline-actions">
          <button class="button button-quiet" type="button" data-open-tab="deadlines">데드라인 보기</button>
        </div>
      </div>
      ${progressContent}
    </div>`;
}

function renderHomeDeadline(item) {
  const status = deadlineProgress(item);
  const statusLabel = status === "overdue"
    ? "기한이 지났어요"
    : status === "warning"
      ? "기한이 얼마 남지 않았어요"
      : status === "unset"
        ? "기간 설정 필요"
        : status === "upcoming"
          ? "시작 전"
          : deadlineRelativeLabel(item);
  return `
    <div class="home-deadline-item ${status === "overdue" ? "is-overdue" : ""} ${status === "warning" ? "is-warning" : ""}">
      <span class="deadline-relative">${escapeHTML(statusLabel)}</span>
      <span class="home-deadline-details">
        <strong>${escapeHTML(item.task)}</strong>
        <small>${item.subject ? `${escapeHTML(item.subject)} · ` : ""}마감 ${escapeHTML(deadlineRelativeLabel(item))} · ${escapeHTML(formatDeadlineDate(item.due))}</small>
      </span>
    </div>`;
}

function attendanceCountsForSubject(subject) {
  const records = data.attendance.filter((item) => item.subject === subject);
  return {
    absent: records.filter((item) => item.status === "absent").length,
    late: records.filter((item) => item.status === "late").length
  };
}

function renderSchedule() {
  const container = document.querySelector("#weekly-schedule");
  const startMinute = Math.floor(
    Math.min(8 * 60, ...data.schedule.map((item) => timeToMinutes(item.start))) / 30
  ) * 30;
  const endMinute = Math.ceil(
    Math.max(22 * 60, ...data.schedule.map((item) => timeToMinutes(item.end))) / 30
  ) * 30;
  const slotCount = (endMinute - startMinute) / 30;
  const now = new Date();
  const weekStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - ((now.getDay() + 6) % 7)
  );
  const headerHeight = 28;
  const parts = [
    '<div class="week-corner" style="grid-column:1;grid-row:1" aria-hidden="true"></div>',
    ...WEEKDAYS.map((day, index) => {
      const date = new Date(
        weekStart.getFullYear(),
        weekStart.getMonth(),
        weekStart.getDate() + index
      );
      const year = date.getFullYear();
      const month = date.getMonth() + 1;
      const dayOfMonth = date.getDate();
      const fullLabel = `${year}년 ${month}월 ${dayOfMonth}일 ${day}요일`;
      return `<div class="week-day-header" style="grid-column:${index + 2};grid-row:1" aria-label="${fullLabel}">
        <span class="week-day-year">${year}년</span>
        <span class="week-day-date">
          <span class="week-day-date-full">${month}월 ${dayOfMonth}일 (${day}요일)</span>
          <span class="week-day-date-compact">${month}/${dayOfMonth} (${day})</span>
        </span>
      </div>`;
    })
  ];

  for (let slot = 0; slot < slotCount; slot += 1) {
    const minute = startMinute + slot * 30;
    const hour = String(Math.floor(minute / 60)).padStart(2, "0");
    const minutes = String(minute % 60).padStart(2, "0");
    const row = slot + 2;
    parts.push(
      `<div class="week-time" style="grid-column:1;grid-row:${row}/${row + 1}">${hour}:${minutes}</div>`,
      ...WEEKDAYS.map((day, index) =>
        `<div class="week-slot" style="grid-column:${index + 2};grid-row:${row}/${row + 1}" aria-hidden="true"></div>`
      )
    );
  }

  const events = data.schedule.map((item) => {
    const weekdayColumn = WEEKDAYS.indexOf(item.weekday) + 2;
    const counts = attendanceCountsForSubject(item.subject);
    const countLabel = `결석 ${counts.absent}회, 지각 ${counts.late}회`;
    const attendanceSummary = counts.absent || counts.late
      ? `<span class="week-attendance-summary" aria-label="${countLabel}">
          ${counts.absent ? `<span class="attendance-count"><span class="attendance-dot is-absent"></span>${counts.absent}</span>` : ""}
          ${counts.late ? `<span class="attendance-count"><span class="attendance-dot is-late"></span>${counts.late}</span>` : ""}
        </span>`
      : "";
    const startOffset = timeToMinutes(item.start) - startMinute;
    const endOffset = timeToMinutes(item.end) - startMinute;
    const firstSlot = Math.floor(startOffset / 30);
    const lastSlot = Math.max(
      firstSlot + 1,
      Math.ceil(endOffset / 30)
    );
    const startRow = firstSlot + 2;
    const endRow = lastSlot + 2;
    const topInset = (startOffset - firstSlot * 30) * 34 / 30;
    const bottomInset = (lastSlot * 30 - endOffset) * 34 / 30;
    return `
      <article class="week-event-wrap" data-weekday="${item.weekday}" style="grid-column:${weekdayColumn};grid-row:${startRow}/${endRow};margin-top:${topInset}px;margin-bottom:${bottomInset}px">
        <button class="week-event-main" type="button" data-attendance-schedule="${item.id}"
          aria-label="${escapeHTML(`${item.weekday}요일 ${item.start}부터 ${item.end}까지 ${item.subject}${item.location ? `, 강의실 ${item.location}` : ""}, 출결 기록. ${countLabel}`)}"
          title="${escapeHTML(`${item.weekday}요일 ${item.start}–${item.end} ${item.subject}${item.location ? ` · ${item.location}` : ""}`)}">
          <strong>${escapeHTML(item.subject)}</strong>
          ${item.location ? `<span class="week-event-location">${escapeHTML(item.location)}</span>` : ""}
          <span class="week-event-meta">
            <span class="week-event-time">${escapeHTML(item.start)}–${escapeHTML(item.end)}</span>
            ${attendanceSummary}
          </span>
        </button>
      </article>`;
  });

  container.style.gridTemplateRows = `${headerHeight}px repeat(${slotCount}, 34px)`;
  container.innerHTML = parts.join("") + events.join("");
  container.setAttribute(
    "aria-label",
    `주간 시간표, ${formatTimeFromMinutes(startMinute)}부터 ${formatTimeFromMinutes(endMinute)}까지`
  );
}

function renderScheduleManagement() {
  const container = document.querySelector("#schedule-management-list");
  const dayGroups = WEEKDAYS.map((day) => {
    const items = data.schedule
      .filter((item) => item.weekday === day)
      .sort((a, b) => a.start.localeCompare(b.start));
    if (!items.length) return "";
    return `<section class="schedule-manage-day">
      <div class="schedule-manage-day-heading">
        <h3>${day}요일</h3>
        <span>${items.length}개</span>
      </div>
      <div class="schedule-manage-items">
        ${items.map((item) => `
          <article class="schedule-manage-item">
            <div class="schedule-manage-main">
              <strong>${escapeHTML(item.subject)}</strong>
              <span>${escapeHTML(item.start)}–${escapeHTML(item.end)}${item.location ? ` · ${escapeHTML(item.location)}` : ""}</span>
            </div>
            <div class="schedule-manage-actions">
              <button class="small-action" type="button" data-edit-managed-schedule="${item.id}">수정</button>
              <button class="small-action" type="button" data-delete-managed-schedule="${item.id}">삭제</button>
            </div>
          </article>`).join("")}
      </div>
    </section>`;
  }).join("");
  container.innerHTML = `${dayGroups || '<p class="list-empty">등록된 일정이 없어요. 새 일정을 추가해 보세요.</p>'}
    <div class="schedule-manage-footer">
      <button class="button button-primary" type="button" data-manage-add-schedule>＋ 일정 추가</button>
    </div>`;
}

function handleScheduleManagementAction(event) {
  const addButton = event.target.closest("[data-manage-add-schedule]");
  if (addButton) {
    openScheduleDialog();
    return;
  }
  const editButton = event.target.closest("[data-edit-managed-schedule]");
  const deleteButton = event.target.closest("[data-delete-managed-schedule]");
  const button = editButton || deleteButton;
  if (!button) return;
  const id = Number(button.dataset.editManagedSchedule || button.dataset.deleteManagedSchedule);
  const item = data.schedule.find((schedule) => schedule.id === id);
  if (!item) return;
  if (editButton) {
    openScheduleDialog(item);
    return;
  }
  deleteScheduleItem(item);
}

function formatTimeFromMinutes(minutes) {
  const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
  const remainder = String(minutes % 60).padStart(2, "0");
  return `${hours}:${remainder}`;
}

function timeToMinutes(value) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function renderStudy() {
  renderSubjectGoals();
  const filterDate = document.querySelector("#study-date-filter").value;
  const filterSubject = document.querySelector("#study-subject-filter").value.trim().toLocaleLowerCase();
  const filtered = data.study_sessions
    .filter((item) => (!filterDate || item.start.slice(0, 10) === filterDate))
    .filter((item) => (!filterSubject || item.subject.toLocaleLowerCase().includes(filterSubject)))
    .sort((a, b) => b.start.localeCompare(a.start));

  const subjects = new Map();
  for (const item of filtered) {
    const totals = subjects.get(item.subject) || { focused: 0, session: 0 };
    totals.focused += item.focused_minutes;
    totals.session += item.session_minutes;
    subjects.set(item.subject, totals);
  }
  const summary = [...subjects.entries()].sort(([a], [b]) => a.localeCompare(b, "ko"));
  document.querySelector("#subject-summary").innerHTML = summary.length
    ? summary.map(([subject, totals]) => {
      const score = density(totals.focused, totals.session);
      return `<div class="summary-item">
        <strong class="summary-subject">${escapeHTML(subject)}</strong>
        <div class="density-track" aria-label="공부 밀도 ${score.toFixed(1)}%">
          <div class="density-fill" style="width:${score}%"></div>
        </div>
        <span class="summary-score">${score.toFixed(1)}%</span>
        <span class="summary-detail">집중 ${formatMinutes(totals.focused)} · 세션 ${formatMinutes(totals.session)}</span>
      </div>`;
    }).join("")
    : '<p class="list-empty">공부 기록을 남기면 과목별 밀도를 볼 수 있어요.</p>';

  document.querySelector("#study-record-list").innerHTML = filtered.length
    ? filtered.map((item) => `
      <div class="record-item">
        <div class="record-main">
          <strong>${escapeHTML(item.subject)}</strong>
          <span>${escapeHTML(item.start)} – ${escapeHTML(item.end)}</span>
        </div>
        <div class="record-metric">${item.density.toFixed(1)}%<small>집중 ${item.focused_minutes} / ${item.session_minutes}분</small></div>
        <div class="record-actions">
          <button class="small-action" type="button" data-edit-study="${item.id}">수정</button>
          <button class="small-action" type="button" data-delete-study="${item.id}">삭제</button>
        </div>
      </div>`).join("")
    : '<p class="list-empty">조건에 맞는 기록이 없어요.</p>';
}

function currentStudyWeek() {
  const now = new Date();
  const monday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - ((now.getDay() + 6) % 7)
  );
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  const dateKey = (date) => localDateTimeInput(date).slice(0, 10);
  const shortDate = (date) => new Intl.DateTimeFormat("ko-KR", {
    month: "numeric",
    day: "numeric"
  }).format(date);
  return {
    start: dateKey(monday),
    end: dateKey(sunday),
    label: `이번 주 ${shortDate(monday)}–${shortDate(sunday)}`
  };
}

function renderSubjectGoals() {
  const range = currentStudyWeek();
  const weeklyTotals = new Map();
  for (const session of data.study_sessions) {
    const date = session.start.slice(0, 10);
    if (date < range.start || date > range.end) continue;
    weeklyTotals.set(
      session.subject,
      (weeklyTotals.get(session.subject) || 0) + session.focused_minutes
    );
  }
  const goals = new Map(data.subject_goals.map((goal) => [goal.subject, goal.weekly_minutes]));
  const subjects = [...new Set([...goals.keys(), ...weeklyTotals.keys()])]
    .sort((a, b) => a.localeCompare(b, "ko"));
  document.querySelector("#study-week-label").textContent = range.label;
  document.querySelector("#study-subject-options").innerHTML = subjects
    .map((subject) => `<option value="${escapeHTML(subject)}"></option>`)
    .join("");
  document.querySelector("#subject-goal-summary").innerHTML = subjects.length
    ? subjects.map((subject) => {
      const focused = weeklyTotals.get(subject) || 0;
      const goal = goals.get(subject);
      if (goal === undefined) {
        return `<div class="subject-goal-item">
          <div class="subject-goal-main">
            <strong>${escapeHTML(subject)}</strong>
            <span>${formatMinutes(focused)} 집중 · 주간 목표 미설정</span>
          </div>
          <button class="small-action" type="button" data-set-subject-goal="${escapeHTML(subject)}">목표 설정</button>
        </div>`;
      }
      const percent = Math.min(100, Math.floor(focused / goal * 100));
      const shortfall = Math.max(0, goal - focused);
      const status = shortfall > 0
        ? `목표보다 ${formatMinutes(shortfall)} 부족`
        : "주간 목표 달성";
      return `<div class="subject-goal-item ${shortfall > 0 ? "is-short" : "is-met"}">
        <div class="subject-goal-main">
          <div class="subject-goal-title">
            <strong>${escapeHTML(subject)}</strong>
            <span>${formatMinutes(focused)} / ${formatMinutes(goal)}</span>
          </div>
          <div class="goal-progress-track" role="progressbar" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100" aria-label="${escapeHTML(subject)} 주간 목표 진행률">
            <span style="width:${percent}%"></span>
          </div>
          <span class="subject-goal-status">${status}</span>
        </div>
        <div class="subject-goal-actions">
          <button class="small-action" type="button" data-edit-subject-goal="${escapeHTML(subject)}">수정</button>
          <button class="small-action" type="button" data-delete-subject-goal="${escapeHTML(subject)}">삭제</button>
        </div>
      </div>`;
    }).join("")
    : '<p class="list-empty">과목별 주간 목표를 설정하거나 공부 기록을 남기면 여기에 표시돼요.</p>';
}

function deadlineCard(item) {
  const status = item.completed ? "completed" : deadlineProgress(item);
  const relative = status === "completed"
    ? "완료"
    : status === "overdue"
      ? "기한이 지났어요"
      : status === "warning"
      ? "기한이 얼마 남지 않았어요"
        : status === "unset"
          ? "기간 설정 필요"
          : status === "upcoming"
            ? "시작 전"
            : deadlineRelativeLabel(item);
  const period = item.start
    ? `${escapeHTML(formatDeadlineDate(item.start))} 시작 · `
    : "기간 미설정 · ";
  return `
    <article class="deadline-item ${status === "overdue" ? "is-overdue" : ""} ${status === "warning" ? "is-warning" : ""} ${item.completed ? "is-completed" : ""}">
      <button class="deadline-complete-button" type="button" data-toggle-deadline="${item.id}"
        aria-label="${item.completed ? "미완료로 변경" : "완료로 표시"}: ${escapeHTML(item.task)}">
        ${item.completed ? "✓" : ""}
      </button>
      <div class="deadline-item-main">
        <div class="deadline-item-title-row">
          <strong>${escapeHTML(item.task)}</strong>
          ${item.priority === "high" ? '<span class="priority-badge">우선</span>' : ""}
        </div>
        <span>${item.subject ? `${escapeHTML(item.subject)} · ` : ""}${period}마감 ${escapeHTML(formatDeadlineDate(item.due))}</span>
      </div>
      <span class="deadline-status">${escapeHTML(relative)}</span>
      <div class="deadline-actions">
        <button class="small-action" type="button" data-edit-deadline="${item.id}">수정</button>
        <button class="small-action" type="button" data-delete-deadline="${item.id}">삭제</button>
      </div>
    </article>`;
}

function renderDeadlines() {
  const active = getActiveDeadlines();
  const completed = data.deadlines
    .filter((item) => item.completed)
    .sort((a, b) => b.due.localeCompare(a.due));
  document.querySelector("#active-deadline-list").innerHTML = active.length
    ? active.map((item) => deadlineCard(item)).join("")
    : '<p class="list-empty">진행 중인 데드라인이 없어요. 새 할 일을 추가해 보세요.</p>';
  document.querySelector("#completed-deadline-list").innerHTML = completed.length
    ? completed.map((item) => deadlineCard(item)).join("")
    : '<p class="list-empty">완료한 일이 여기에 표시돼요.</p>';
}

function deadlineDefaultInput() {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(23, 59, 0, 0);
  return localDateTimeInput(tomorrow);
}

function resetDeadlineForm() {
  elements.deadlineForm.reset();
  elements.deadlineForm.elements.start.value = localDateTimeInput(new Date());
  elements.deadlineForm.elements.due.value = deadlineDefaultInput();
  elements.deadlineForm.elements.priority.value = "normal";
  editingDeadlineId = null;
  document.querySelector("#deadline-form-title").textContent = "할 일 추가";
  elements.deadlineForm.querySelector('[type="submit"]').textContent = "데드라인 저장";
  document.querySelector("#cancel-deadline-edit").hidden = true;
  elements.deadlineError.textContent = "";
}

function editDeadline(id) {
  const item = data.deadlines.find((deadline) => deadline.id === id);
  if (!item) return;
  editingDeadlineId = item.id;
  elements.deadlineForm.elements.task.value = item.task;
  elements.deadlineForm.elements.subject.value = item.subject;
  elements.deadlineForm.elements.start.value = item.start || "";
  elements.deadlineForm.elements.due.value = item.due;
  elements.deadlineForm.elements.priority.value = item.priority;
  document.querySelector("#deadline-form-title").textContent = "데드라인 수정";
  elements.deadlineForm.querySelector('[type="submit"]').textContent = "수정 저장";
  document.querySelector("#cancel-deadline-edit").hidden = false;
  elements.deadlineError.textContent = "";
  elements.deadlineForm.scrollIntoView({ behavior: "smooth", block: "center" });
  elements.deadlineForm.elements.task.focus();
}

function submitDeadline(event) {
  event.preventDefault();
  const form = elements.deadlineForm;
  const task = form.elements.task.value.trim();
  const subject = form.elements.subject.value.trim();
  const start = form.elements.start.value;
  const due = form.elements.due.value;
  const priority = form.elements.priority.value;
  if (!task) {
    elements.deadlineError.textContent = "할 일을 입력해 주세요.";
    return;
  }
  if (!validDateTimeLocal(due)) {
    elements.deadlineError.textContent = "올바른 마감 날짜와 시간을 입력해 주세요.";
    return;
  }
  if (!validDateTimeLocal(start) || start >= due) {
    elements.deadlineError.textContent = "기간 시작은 마감 날짜와 시간보다 앞서야 해요.";
    return;
  }
  if (!["normal", "high"].includes(priority)) {
    elements.deadlineError.textContent = "우선순위를 선택해 주세요.";
    return;
  }

  const previousDeadlines = data.deadlines.map((item) => ({ ...item }));
  if (editingDeadlineId === null) {
    data.deadlines.push({
      id: nextId(data.deadlines),
      task,
      subject,
      start,
      due,
      priority,
      completed: false
    });
  } else {
    const item = data.deadlines.find((deadline) => deadline.id === editingDeadlineId);
    if (!item) {
      elements.deadlineError.textContent = "수정할 데드라인을 찾을 수 없습니다.";
      return;
    }
    Object.assign(item, { task, subject, start, due, priority });
  }

  if (!saveData()) {
    data.deadlines = previousDeadlines;
    return;
  }
  const wasEditing = editingDeadlineId !== null;
  resetDeadlineForm();
  renderAll();
  showStatus(wasEditing ? "데드라인을 수정했어요." : "데드라인을 추가했어요.");
}

function handleDeadlineAction(event) {
  const toggleButton = event.target.closest("[data-toggle-deadline]");
  const editButton = event.target.closest("[data-edit-deadline]");
  const deleteButton = event.target.closest("[data-delete-deadline]");
  const clickedButton = toggleButton || editButton || deleteButton;
  if (!clickedButton) return;
  const id = Number(
    clickedButton.dataset.toggleDeadline ||
    clickedButton.dataset.editDeadline ||
    clickedButton.dataset.deleteDeadline
  );
  const item = data.deadlines.find((deadline) => deadline.id === id);
  if (!item) return;

  if (toggleButton) {
    const previousCompleted = item.completed;
    item.completed = !item.completed;
    if (!saveData()) {
      item.completed = previousCompleted;
      return;
    }
    renderAll();
    showStatus(item.completed ? "할 일을 완료로 표시했어요." : "할 일을 진행 중으로 되돌렸어요.");
  } else if (editButton) {
    editDeadline(id);
  } else if (window.confirm(`"${item.task}" 데드라인을 삭제할까요?`)) {
    const previousDeadlines = data.deadlines;
    data.deadlines = data.deadlines.filter((deadline) => deadline.id !== id);
    if (saveData()) {
      renderAll();
      showStatus("데드라인을 삭제했어요.");
    } else {
      data.deadlines = previousDeadlines;
    }
  }
}

function rankReasons(records) {
  const counts = new Map();
  for (const record of records) counts.set(record.reason, (counts.get(record.reason) || 0) + 1);
  const ranked = [...counts.entries()].sort(([reasonA, countA], [reasonB, countB]) =>
    countB - countA || reasonA.localeCompare(reasonB, "ko")
  );
  if (ranked.length === 0) return [];
  const threshold = ranked[Math.min(2, ranked.length - 1)][1];
  let previousCount = null;
  let rank = 0;
  return ranked.filter(([, count]) => count >= threshold).map(([reason, count], index) => {
    if (count !== previousCount) rank = index + 1;
    previousCount = count;
    return { reason, count, rank };
  });
}

function renderReasons() {
  const ranked = rankReasons(data.procrastination);
  document.querySelector("#reason-ranking").innerHTML = ranked.length
    ? ranked.map(({ reason, count, rank }) => `
      <div class="ranking-item">
        <span class="rank-number">${rank}</span>
        <strong class="ranking-reason">${escapeHTML(reason)}</strong>
        <span class="ranking-count">${count}회</span>
      </div>`).join("")
    : '<p class="list-empty">미룬 이유를 기록하면 패턴을 함께 살펴볼게요.</p>';

  const suggestion = document.querySelector("#suggestion-text");
  if (ranked.length) {
    const suggestions = ranked.flatMap(({ reason }) => SUGGESTIONS[reason] || SUGGESTIONS.기타);
    suggestion.textContent = suggestions[Math.floor(Math.random() * suggestions.length)];
  } else {
    suggestion.textContent = "기록이 쌓이면 나에게 맞는 작은 제안을 보여드릴게요.";
  }

  const records = [...data.procrastination].sort((a, b) =>
    b.date.localeCompare(a.date)
  );
  document.querySelector("#reason-record-list").innerHTML = records.length
    ? records.map((item) => {
      const index = data.procrastination.indexOf(item);
      return `
      <div class="record-item">
        <div class="record-main"><strong>${escapeHTML(item.task)}</strong><span>${escapeHTML(item.date)}</span></div>
        <div class="record-metric">${escapeHTML(item.reason)}</div>
        <div class="record-actions">
          <button class="small-action" type="button" data-edit-reason="${index}">수정</button>
          <button class="small-action" type="button" data-delete-reason="${index}">삭제</button>
        </div>
      </div>`;
    }).join("")
    : '<p class="list-empty">아직 남긴 마음 기록이 없어요.</p>';
}

function openScheduleDialog(item = null) {
  editingScheduleId = item ? item.id : null;
  const form = elements.scheduleForm;
  form.reset();
  form.elements.weekday.innerHTML = WEEKDAYS.map((day) =>
    `<option value="${day}">${day}요일</option>`
  ).join("");
  form.elements.weekday.value = item ? item.weekday : selectedWeekday;
  if (item) {
    form.elements.subject.value = item.subject;
    form.elements.location.value = item.location || "";
    form.elements.start.value = item.start;
    form.elements.end.value = item.end;
    document.querySelector("#schedule-dialog-title").textContent = "일정 수정";
  } else {
    document.querySelector("#schedule-dialog-title").textContent = "일정 추가";
    form.elements.location.value = "";
    form.elements.start.value = "09:00";
    form.elements.end.value = "10:00";
  }
  elements.scheduleError.textContent = "";
  elements.scheduleDialog.showModal();
}

function dateForWeekday(weekday) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  const todayIndex = (date.getDay() + 6) % 7;
  const targetIndex = WEEKDAYS.indexOf(weekday);
  const daysSince = (todayIndex - targetIndex + WEEKDAYS.length) % WEEKDAYS.length;
  date.setDate(date.getDate() - daysSince);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function attendanceFor(scheduleId, date) {
  return data.attendance.find(
    (item) => item.schedule_id === scheduleId && item.date === date
  );
}

function openSubjectMaterialDatabase() {
  if (!window.indexedDB) {
    return Promise.reject(new Error("이 브라우저는 강의자료 저장 기능을 지원하지 않습니다."));
  }
  if (subjectMaterialDatabasePromise) return subjectMaterialDatabasePromise;

  subjectMaterialDatabasePromise = new Promise((resolve, reject) => {
    const request = window.indexedDB.open(SUBJECT_MATERIAL_DB, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      const store = database.objectStoreNames.contains(SUBJECT_MATERIAL_STORE)
        ? request.transaction.objectStore(SUBJECT_MATERIAL_STORE)
        : database.createObjectStore(SUBJECT_MATERIAL_STORE, {
          keyPath: "id",
          autoIncrement: true
        });
      if (!store.indexNames.contains("subject")) {
        store.createIndex("subject", "subject", { unique: false });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        subjectMaterialDatabasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => {
      subjectMaterialDatabasePromise = null;
      reject(request.error || new Error("강의자료 저장소를 열 수 없습니다."));
    };
    request.onblocked = () => {
      subjectMaterialDatabasePromise = null;
      reject(new Error("다른 탭에서 강의자료 저장소를 사용 중입니다. 해당 탭을 새로고침해 주세요."));
    };
  });
  return subjectMaterialDatabasePromise;
}

function waitForDatabaseTransaction(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(
      transaction.error || new Error("강의자료 저장 작업에 실패했습니다.")
    );
    transaction.onabort = () => reject(
      transaction.error || new Error("강의자료 저장 작업이 취소되었습니다.")
    );
  });
}

function getDatabaseRequestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(
      request.error || new Error("강의자료를 불러오지 못했습니다.")
    );
  });
}

async function getSubjectMaterials(subject) {
  const database = await openSubjectMaterialDatabase();
  const transaction = database.transaction(SUBJECT_MATERIAL_STORE, "readonly");
  const request = transaction
    .objectStore(SUBJECT_MATERIAL_STORE)
    .index("subject")
    .getAll(subject);
  const materials = await getDatabaseRequestResult(request);
  return materials.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

async function saveSubjectMaterials(subject, materials) {
  const database = await openSubjectMaterialDatabase();
  const transaction = database.transaction(SUBJECT_MATERIAL_STORE, "readwrite");
  const completed = waitForDatabaseTransaction(transaction);
  const store = transaction.objectStore(SUBJECT_MATERIAL_STORE);
  for (const material of materials) {
    const extension = material.file.name.match(/\.[^.]+$/)?.[0] || "";
    const downloadName = extension &&
      !material.displayName.toLowerCase().endsWith(extension.toLowerCase())
      ? `${material.displayName}${extension}`
      : material.displayName;
    store.add({
      subject,
      name: material.file.name,
      displayName: material.displayName,
      downloadName,
      type: material.file.type,
      size: material.file.size,
      addedAt: new Date().toISOString(),
      blob: material.file
    });
  }
  await completed;
}

async function deleteSubjectMaterial(id) {
  const database = await openSubjectMaterialDatabase();
  const transaction = database.transaction(SUBJECT_MATERIAL_STORE, "readwrite");
  const completed = waitForDatabaseTransaction(transaction);
  transaction.objectStore(SUBJECT_MATERIAL_STORE).delete(id);
  await completed;
}

function formatSubjectMaterialSize(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function releaseSubjectMaterialObjectUrls() {
  subjectMaterialObjectUrls.forEach((url) => URL.revokeObjectURL(url));
  subjectMaterialObjectUrls = [];
}

async function renderSubjectMaterials(subject, scheduleId = attendanceScheduleId) {
  const container = document.querySelector("#subject-material-list");
  releaseSubjectMaterialObjectUrls();
  container.innerHTML = '<p class="list-empty">강의자료를 불러오는 중이에요.</p>';
  const materials = await getSubjectMaterials(subject);
  if (!elements.attendanceDialog.open || attendanceScheduleId !== scheduleId) return;
  if (!materials.length) {
    container.innerHTML = '<p class="list-empty">저장된 강의자료가 없어요.</p>';
    return;
  }

  container.innerHTML = materials.map((material) => {
    if (!(material.blob instanceof Blob)) {
      throw new Error("저장된 강의자료를 읽을 수 없습니다. 파일을 다시 추가해 주세요.");
    }
    const displayName = material.displayName || material.name;
    const downloadName = material.downloadName || material.name;
    const url = URL.createObjectURL(material.blob);
    subjectMaterialObjectUrls.push(url);
    const addedDate = new Date(material.addedAt);
    const dateLabel = Number.isNaN(addedDate.getTime())
      ? ""
      : new Intl.DateTimeFormat("ko-KR", { month: "numeric", day: "numeric" }).format(addedDate);
    return `<article class="subject-material-item">
      <div class="subject-material-info">
        <strong>${escapeHTML(displayName)}</strong>
        <span>${formatSubjectMaterialSize(material.size)}${dateLabel ? ` · ${dateLabel} 추가` : ""}</span>
      </div>
      <div class="subject-material-actions">
        <a class="material-action" href="${url}" target="_blank" rel="noopener">열기</a>
        <a class="material-action" href="${url}" download="${escapeHTML(downloadName)}">다운로드</a>
        <button class="material-action" type="button" data-delete-subject-material="${material.id}">삭제</button>
      </div>
    </article>`;
  }).join("");
}

function renderPendingSubjectMaterials() {
  const section = document.querySelector("#subject-material-pending");
  const container = document.querySelector("#subject-material-pending-list");
  section.hidden = pendingSubjectMaterials.length === 0;
  container.innerHTML = pendingSubjectMaterials.map((material, index) => `
    <div class="subject-material-pending-item">
      <span class="subject-material-pending-file">${escapeHTML(material.file.name)} · ${formatSubjectMaterialSize(material.file.size)}</span>
      <label>
        자료 이름
        <input type="text" maxlength="100" value="${escapeHTML(material.displayName)}" data-subject-material-name="${index}" aria-label="자료 ${index + 1} 이름">
      </label>
    </div>
  `).join("");
}

function defaultSubjectMaterialName(fileName) {
  const extensionIndex = fileName.lastIndexOf(".");
  return extensionIndex > 0 ? fileName.slice(0, extensionIndex) : fileName;
}

function clearPendingSubjectMaterials() {
  pendingSubjectMaterials = [];
  document.querySelector("#subject-material-files").value = "";
  elements.attendanceError.textContent = "";
  renderPendingSubjectMaterials();
}

function handleSubjectMaterialFiles(event) {
  const input = event.currentTarget;
  const files = Array.from(input.files || []);
  input.value = "";
  if (!files.length) return;
  const errorElement = document.querySelector("#subject-material-error");
  const tooLarge = files.find((file) => file.size > MAX_SUBJECT_MATERIAL_SIZE);
  if (tooLarge) {
    errorElement.textContent = `"${tooLarge.name}" 파일이 25MB를 초과합니다. 더 작은 파일을 선택해 주세요.`;
    clearPendingSubjectMaterials();
    return;
  }
  errorElement.textContent = "";
  pendingSubjectMaterials = files.map((file) => ({
    file,
    displayName: defaultSubjectMaterialName(file.name)
  }));
  renderPendingSubjectMaterials();
}

async function handleSaveSubjectMaterials() {
  if (!pendingSubjectMaterials.length) return;
  const schedule = data.schedule.find((item) => item.id === attendanceScheduleId);
  const errorElement = document.querySelector("#subject-material-error");
  if (!schedule) {
    errorElement.textContent = "과목 정보를 찾을 수 없어 자료를 저장하지 못했습니다.";
    return;
  }
  const nameInputs = Array.from(
    document.querySelectorAll("[data-subject-material-name]")
  );
  const materials = pendingSubjectMaterials.map((material, index) => ({
    ...material,
    displayName: nameInputs[index].value.trim()
  }));
  if (materials.some((material) => !material.displayName)) {
    errorElement.textContent = "각 강의자료의 이름을 입력해 주세요.";
    nameInputs.find((input) => !input.value.trim())?.focus();
    return;
  }

  const saveButton = document.querySelector("#save-subject-materials");
  saveButton.disabled = true;
  errorElement.textContent = "";
  try {
    await saveSubjectMaterials(schedule.subject, materials);
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    errorElement.textContent = `강의자료를 저장하지 못했습니다. ${details}`;
    showStatus("강의자료를 저장하지 못했습니다.", "error");
    return;
  } finally {
    saveButton.disabled = false;
  }

  clearPendingSubjectMaterials();
  try {
    await renderSubjectMaterials(schedule.subject, schedule.id);
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    errorElement.textContent = `자료는 저장했지만 목록을 새로고침하지 못했습니다. ${details}`;
    showStatus("강의자료를 저장했지만 목록을 새로고침하지 못했습니다.", "error");
    return;
  }
  showStatus(`${materials.length}개 강의자료를 저장했어요.`);
}

async function handleSubjectMaterialAction(event) {
  const button = event.target.closest("[data-delete-subject-material]");
  if (!button) return;
  const id = Number(button.dataset.deleteSubjectMaterial);
  if (!Number.isInteger(id)) return;
  const row = button.closest(".subject-material-item");
  const name = row.querySelector(".subject-material-info strong").textContent;
  if (!window.confirm(`"${name}" 자료를 삭제할까요?`)) return;
  const schedule = data.schedule.find((item) => item.id === attendanceScheduleId);
  if (!schedule) {
    document.querySelector("#subject-material-error").textContent =
      "과목 정보를 찾을 수 없어 자료를 삭제하지 못했습니다.";
    return;
  }
  try {
    await deleteSubjectMaterial(id);
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    document.querySelector("#subject-material-error").textContent =
      `강의자료를 삭제하지 못했습니다. ${details}`;
    showStatus("강의자료를 삭제하지 못했습니다.", "error");
    return;
  }
  try {
    await renderSubjectMaterials(schedule.subject, schedule.id);
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    document.querySelector("#subject-material-error").textContent =
      `자료는 삭제했지만 목록을 새로고침하지 못했습니다. ${details}`;
    showStatus("강의자료를 삭제했지만 목록을 새로고침하지 못했습니다.", "error");
    return;
  }
  showStatus("강의자료를 삭제했어요.");
}

function selectAttendanceStatus(status) {
  const radio = elements.attendanceForm.querySelector(
    `input[name="status"][value="${status}"]`
  );
  if (radio) radio.checked = true;
}

function openAttendanceDialog(item) {
  attendanceScheduleId = item.id;
  elements.attendanceForm.reset();
  clearPendingSubjectMaterials();
  document.querySelector("#attendance-dialog-title").textContent = "출결 기록";
  document.querySelector("#attendance-subject").textContent =
    `${item.subject}${item.location ? ` · ${item.location}` : ""} · ${item.weekday}요일 ${item.start}–${item.end}`;
  const dateInput = elements.attendanceForm.elements.date;
  dateInput.max = todayString();
  dateInput.value = dateForWeekday(item.weekday);
  const record = attendanceFor(item.id, dateInput.value);
  selectAttendanceStatus(record ? record.status : "unrecorded");
  elements.attendanceError.textContent = "";
  document.querySelector("#subject-material-error").textContent = "";
  elements.attendanceDialog.showModal();
  renderSubjectMaterials(item.subject, item.id).catch((error) => {
    if (!elements.attendanceDialog.open || attendanceScheduleId !== item.id) return;
    const details = error instanceof Error ? error.message : String(error);
    document.querySelector("#subject-material-list").innerHTML = "";
    document.querySelector("#subject-material-error").textContent =
      `강의자료를 불러오지 못했습니다. ${details}`;
  });
}

function saveAttendance(event) {
  event.preventDefault();
  if (pendingSubjectMaterials.length) {
    elements.attendanceError.textContent =
      "강의자료 이름을 설정한 뒤 자료 저장을 누르거나 취소해 주세요.";
    return;
  }
  const schedule = data.schedule.find((item) => item.id === attendanceScheduleId);
  if (!schedule) {
    elements.attendanceError.textContent = "시간표를 찾을 수 없습니다. 닫고 다시 시도해 주세요.";
    return;
  }
  const date = elements.attendanceForm.elements.date.value;
  const selectedStatus = elements.attendanceForm.querySelector(
    'input[name="status"]:checked'
  );
  const status = selectedStatus ? selectedStatus.value : "";
  if (!validDate(date) || date > todayString()) {
    elements.attendanceError.textContent = "오늘 또는 이전 날짜를 선택해 주세요.";
    return;
  }
  const dateWeekday = WEEKDAYS[(new Date(`${date}T12:00:00`).getDay() + 6) % 7];
  if (dateWeekday !== schedule.weekday) {
    elements.attendanceError.textContent = `${schedule.weekday}요일 수업 날짜를 선택해 주세요.`;
    return;
  }
  if (!["unrecorded", "present", "late", "absent"].includes(status)) {
    elements.attendanceError.textContent = "출결 상태를 선택해 주세요.";
    return;
  }

  const previousAttendance = data.attendance.map((item) => ({ ...item }));
  const existing = attendanceFor(schedule.id, date);
  if (status === "unrecorded") {
    data.attendance = data.attendance.filter(
      (item) => !(item.schedule_id === schedule.id && item.date === date)
    );
  } else if (existing) {
    existing.subject = schedule.subject;
    existing.status = status;
  } else {
    data.attendance.push({
      id: nextId(data.attendance),
      schedule_id: schedule.id,
      subject: schedule.subject,
      date,
      status
    });
  }

  if (!saveData()) {
    data.attendance = previousAttendance;
    return;
  }
  elements.attendanceDialog.close();
  renderAll();
  showStatus(status === "unrecorded" ? "출결 기록을 지웠어요." : "출결을 기록했어요.");
}

function deleteScheduleItem(item) {
  if (!window.confirm(`${item.subject} 일정을 삭제할까요?`)) return;
  const previousSchedule = data.schedule;
  data.schedule = data.schedule.filter((row) => row.id !== item.id);
  if (saveData()) {
    if (elements.attendanceDialog.open) elements.attendanceDialog.close();
    renderAll();
    showStatus("시간표를 삭제했어요.");
  } else {
    data.schedule = previousSchedule;
  }
}

function scheduleConflict(weekday, start, end, excludeId) {
  return data.schedule.find((item) =>
    item.id !== excludeId &&
    item.weekday === weekday &&
    start < item.end &&
    item.start < end
  );
}

function submitSchedule(event) {
  event.preventDefault();
  const form = elements.scheduleForm;
  const subject = form.elements.subject.value.trim();
  const location = form.elements.location.value.trim();
  const weekday = form.elements.weekday.value;
  const start = form.elements.start.value;
  const end = form.elements.end.value;
  if (!subject) {
    elements.scheduleError.textContent = "과목 이름을 입력해 주세요.";
    return;
  }
  if (location.length > 100) {
    elements.scheduleError.textContent = "강의실·위치는 100자 이내로 입력해 주세요.";
    return;
  }
  if (!validTime(start) || !validTime(end) || start >= end) {
    elements.scheduleError.textContent = "종료 시간은 시작 시간보다 늦어야 해요.";
    return;
  }
  const conflict = scheduleConflict(weekday, start, end, editingScheduleId);
  if (conflict) {
    elements.scheduleError.textContent = `${conflict.start}~${conflict.end} ${conflict.subject} 일정과 겹쳐요.`;
    return;
  }
  const previousSchedule = data.schedule.map((item) => ({ ...item }));
  const wasEditing = editingScheduleId !== null;
  if (!wasEditing) {
    data.schedule.push({ id: nextId(data.schedule), subject, location, weekday, start, end });
  } else {
    const item = data.schedule.find((row) => row.id === editingScheduleId);
    Object.assign(item, { subject, location, weekday, start, end });
  }
  if (!saveData()) {
    data.schedule = previousSchedule;
    return;
  }
  selectedWeekday = weekday;
  elements.scheduleDialog.close();
  renderAll();
  showStatus(wasEditing ? "시간표를 수정했어요." : "시간표를 추가했어요.");
}

function submitStudy(event) {
  event.preventDefault();
  const form = elements.studyForm;
  const subject = form.elements.subject.value.trim();
  const startValue = form.elements.start.value;
  const endValue = form.elements.end.value;
  const focused = Number(form.elements.focused.value);
  const start = new Date(startValue);
  const end = new Date(endValue);
  const total = Math.floor((end.getTime() - start.getTime()) / 60000);
  if (!subject || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    showStatus("과목과 시작·종료 시각을 확인해 주세요.", "error");
    return;
  }
  if (total <= 0) {
    showStatus("종료 시각은 시작 시각보다 늦어야 해요.", "error");
    return;
  }
  if (!Number.isInteger(focused) || focused < 0 || focused > total) {
    showStatus(`집중 시간은 0분부터 세션 시간(${total}분) 사이로 입력해 주세요.`, "error");
    return;
  }
  const isEditing = editingStudyId !== null;
  const record = {
    id: isEditing ? editingStudyId : nextId(data.study_sessions),
    subject,
    start: startValue.replace("T", " "),
    end: endValue.replace("T", " "),
    session_minutes: total,
    focused_minutes: focused,
    density: density(focused, total)
  };
  const previousSessions = data.study_sessions.map((item) => ({ ...item }));
  if (isEditing) {
    const index = data.study_sessions.findIndex((item) => item.id === editingStudyId);
    if (index === -1) {
      showStatus("수정할 공부 기록을 찾을 수 없습니다.", "error");
      return;
    }
    data.study_sessions[index] = record;
  } else {
    data.study_sessions.push(record);
  }
  if (!saveData()) {
    data.study_sessions = previousSessions;
    return;
  }
  resetStudyForm();
  renderAll();
  showStatus(
    isEditing
      ? `공부 기록을 수정했어요. 밀도 ${record.density.toFixed(1)}점`
      : `공부 기록을 저장했어요. 밀도 ${record.density.toFixed(1)}점`
  );
}

function submitReason(event) {
  event.preventDefault();
  const form = elements.reasonForm;
  const date = form.elements.date.value;
  const task = form.elements.task.value.trim();
  const selectedReason = form.querySelector('input[name="reason"]:checked');
  if (!validDate(date) || !task || !selectedReason) {
    showStatus("올바른 날짜와 할 일, 이유를 모두 입력해 주세요.", "error");
    return;
  }
  const record = { date, task, reason: selectedReason.value };
  const previousRecords = data.procrastination.map((item) => ({ ...item }));
  const isEditing = editingReasonIndex !== null;
  if (isEditing) {
    if (!data.procrastination[editingReasonIndex]) {
      showStatus("수정할 미루기 기록을 찾을 수 없습니다.", "error");
      return;
    }
    data.procrastination[editingReasonIndex] = record;
  } else {
    data.procrastination.push(record);
  }
  if (!saveData()) {
    data.procrastination = previousRecords;
    return;
  }
  resetReasonForm();
  renderAll();
  showStatus(
    isEditing
      ? "미루기 기록을 수정했어요."
      : "마음을 기록했어요. 자신을 탓하지 않아도 괜찮아요."
  );
}

function setStudyDefaults() {
  const form = elements.studyForm;
  const now = new Date();
  const start = new Date(now.getTime() - 60 * 60000);
  form.elements.start.value = localDateTimeInput(start);
  form.elements.end.value = localDateTimeInput(now);
  form.elements.focused.value = 45;
}

function resetSubjectGoalForm() {
  elements.subjectGoalForm.reset();
  editingSubjectGoal = null;
  elements.subjectGoalForm.querySelector('[type="submit"]').textContent = "목표 설정";
  document.querySelector("#cancel-subject-goal-edit").hidden = true;
}

function editSubjectGoal(subject) {
  const goal = data.subject_goals.find((item) => item.subject === subject);
  if (!goal) return;
  editingSubjectGoal = subject;
  elements.subjectGoalForm.elements.subject.value = goal.subject;
  elements.subjectGoalForm.elements.hours.value = String(goal.weekly_minutes / 60);
  elements.subjectGoalForm.querySelector('[type="submit"]').textContent = "목표 수정";
  document.querySelector("#cancel-subject-goal-edit").hidden = false;
  elements.subjectGoalForm.scrollIntoView({ behavior: "smooth", block: "center" });
  elements.subjectGoalForm.elements.hours.focus();
}

function submitSubjectGoal(event) {
  event.preventDefault();
  const subject = elements.subjectGoalForm.elements.subject.value.trim();
  const hours = Number(elements.subjectGoalForm.elements.hours.value);
  const weeklyMinutes = hours * 60;
  if (
    !subject ||
    !Number.isFinite(hours) ||
    hours < 0.5 ||
    hours > 168 ||
    !Number.isInteger(weeklyMinutes)
  ) {
    showStatus("과목과 0.5~168시간 사이의 주간 목표를 입력해 주세요. 0.5시간 단위로 설정할 수 있어요.", "error");
    return;
  }
  const previousGoals = data.subject_goals.map((goal) => ({ ...goal }));
  const existingIndex = data.subject_goals.findIndex((goal) => goal.subject === subject);
  if (editingSubjectGoal !== null) {
    const editingIndex = data.subject_goals.findIndex((goal) => goal.subject === editingSubjectGoal);
    if (editingIndex === -1) {
      showStatus("수정할 과목 목표를 찾을 수 없습니다.", "error");
      return;
    }
    if (existingIndex !== -1 && existingIndex !== editingIndex) {
      showStatus("이미 목표가 설정된 과목입니다.", "error");
      return;
    }
    data.subject_goals[editingIndex] = { subject, weekly_minutes: weeklyMinutes };
  } else if (existingIndex !== -1) {
    data.subject_goals[existingIndex].weekly_minutes = weeklyMinutes;
  } else {
    data.subject_goals.push({ subject, weekly_minutes: weeklyMinutes });
  }
  if (!saveData()) {
    data.subject_goals = previousGoals;
    return;
  }
  resetSubjectGoalForm();
  renderStudy();
  showStatus(`${subject} 주간 목표를 저장했어요.`);
}

function handleSubjectGoalAction(event) {
  const button = event.target.closest(
    "[data-set-subject-goal], [data-edit-subject-goal], [data-delete-subject-goal]"
  );
  if (!button) return;
  const subject = button.dataset.setSubjectGoal ||
    button.dataset.editSubjectGoal ||
    button.dataset.deleteSubjectGoal;
  if (button.hasAttribute("data-set-subject-goal")) {
    resetSubjectGoalForm();
    elements.subjectGoalForm.elements.subject.value = subject;
    elements.subjectGoalForm.elements.hours.focus();
    return;
  }
  if (button.hasAttribute("data-edit-subject-goal")) {
    editSubjectGoal(subject);
    return;
  }
  if (!window.confirm(`${subject} 주간 목표를 삭제할까요?`)) return;
  const previousGoals = data.subject_goals.map((goal) => ({ ...goal }));
  data.subject_goals = data.subject_goals.filter((goal) => goal.subject !== subject);
  if (!saveData()) {
    data.subject_goals = previousGoals;
    return;
  }
  if (editingSubjectGoal === subject) resetSubjectGoalForm();
  renderStudy();
  showStatus(`${subject} 주간 목표를 삭제했어요.`);
}

function resetStudyForm() {
  elements.studyForm.reset();
  setStudyDefaults();
  editingStudyId = null;
  document.querySelector("#study-form-title").textContent = "기록 추가";
  elements.studyForm.querySelector('[type="submit"]').textContent = "기록 저장";
  document.querySelector("#cancel-study-edit").hidden = true;
}

function editStudy(id) {
  const item = data.study_sessions.find((session) => session.id === id);
  if (!item) return;
  editingStudyId = item.id;
  elements.studyForm.elements.subject.value = item.subject;
  elements.studyForm.elements.start.value = item.start.replace(" ", "T");
  elements.studyForm.elements.end.value = item.end.replace(" ", "T");
  elements.studyForm.elements.focused.value = item.focused_minutes;
  document.querySelector("#study-form-title").textContent = "공부 기록 수정";
  elements.studyForm.querySelector('[type="submit"]').textContent = "수정 저장";
  document.querySelector("#cancel-study-edit").hidden = false;
  elements.studyForm.scrollIntoView({ behavior: "smooth", block: "center" });
  elements.studyForm.elements.subject.focus();
}

function handleStudyRecordAction(event) {
  const editButton = event.target.closest("[data-edit-study]");
  const deleteButton = event.target.closest("[data-delete-study]");
  const button = editButton || deleteButton;
  if (!button) return;
  const id = Number(button.dataset.editStudy || button.dataset.deleteStudy);
  const item = data.study_sessions.find((session) => session.id === id);
  if (!item) return;
  if (editButton) {
    editStudy(id);
    return;
  }
  if (!window.confirm(`"${item.subject}" 공부 기록을 삭제할까요?`)) return;
  const previousSessions = data.study_sessions.map((session) => ({ ...session }));
  data.study_sessions = data.study_sessions.filter((session) => session.id !== id);
  if (!saveData()) {
    data.study_sessions = previousSessions;
    return;
  }
  if (editingStudyId === id) resetStudyForm();
  renderAll();
  showStatus("공부 기록을 삭제했어요.");
}

function resetReasonForm() {
  elements.reasonForm.reset();
  elements.reasonForm.elements.date.value = todayString();
  editingReasonIndex = null;
  document.querySelector("#reason-form-title").textContent = "미룬 이유 기록";
  elements.reasonForm.querySelector('[type="submit"]').textContent = "마음 기록하기";
  document.querySelector("#cancel-reason-edit").hidden = true;
}

function editReason(index) {
  const item = data.procrastination[index];
  if (!item) return;
  editingReasonIndex = index;
  elements.reasonForm.elements.date.value = item.date;
  elements.reasonForm.elements.task.value = item.task;
  elements.reasonForm.querySelectorAll('input[name="reason"]').forEach((input) => {
    input.checked = input.value === item.reason;
  });
  document.querySelector("#reason-form-title").textContent = "미루기 기록 수정";
  elements.reasonForm.querySelector('[type="submit"]').textContent = "수정 저장";
  document.querySelector("#cancel-reason-edit").hidden = false;
  elements.reasonForm.scrollIntoView({ behavior: "smooth", block: "center" });
  elements.reasonForm.elements.task.focus();
}

function handleReasonRecordAction(event) {
  const editButton = event.target.closest("[data-edit-reason]");
  const deleteButton = event.target.closest("[data-delete-reason]");
  const button = editButton || deleteButton;
  if (!button) return;
  const index = Number(button.dataset.editReason || button.dataset.deleteReason);
  const item = data.procrastination[index];
  if (!item) return;
  if (editButton) {
    editReason(index);
    return;
  }
  if (!window.confirm(`"${item.task}" 미루기 기록을 삭제할까요?`)) return;
  const previousRecords = data.procrastination.map((record) => ({ ...record }));
  data.procrastination.splice(index, 1);
  if (!saveData()) {
    data.procrastination = previousRecords;
    return;
  }
  resetReasonForm();
  renderAll();
  showStatus("미루기 기록을 삭제했어요.");
}

function exportData() {
  const file = new Blob([`${JSON.stringify(data, null, 2)}\n`], {
    type: "application/json;charset=utf-8"
  });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = `study_data_${todayString()}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showStatus("JSON 백업 파일을 다운로드했어요.");
}

async function importData(file) {
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const imported = validateData(parsed);
    if (!window.confirm("가져온 데이터로 현재 이 기기의 기록을 바꿀까요?")) return;
    const previousData = data;
    data = imported;
    if (!saveData()) {
      data = previousData;
      return;
    }
    renderAll();
    showStatus("백업 데이터를 가져왔어요.");
  } catch (error) {
    showStatus(`백업을 가져오지 못했습니다. 기존 기록은 그대로예요. ${error.message}`, "error");
  } finally {
    document.querySelector("#import-file").value = "";
  }
}

function renderAll() {
  renderHome();
  renderSchedule();
  renderScheduleManagement();
  renderStudy();
  renderReasons();
  renderDeadlines();
}

function refreshDeadlineDisplays() {
  if (!data) return;
  renderHome();
  renderDeadlines();
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshDeadlineDisplays();
});
window.setInterval(refreshDeadlineDisplays, 60000);

document.querySelectorAll(".tab-button").forEach((button) => {
  button.addEventListener("click", () => activateTab(button.dataset.tab));
});
document.querySelectorAll("[data-open-tab]").forEach((button) => {
  button.addEventListener("click", () => activateTab(button.dataset.openTab));
});
document.querySelector("#panel-home").addEventListener("click", (event) => {
  const button = event.target.closest(
    ".featured-deadline [data-open-tab], .featured-deadline-empty [data-open-tab]"
  );
  if (button) activateTab(button.dataset.openTab);
});

document.querySelector("#add-schedule-button").addEventListener("click", () => openScheduleDialog());
document.querySelector("#manage-schedule-button").addEventListener("click", () => {
  renderScheduleManagement();
  elements.scheduleManagementDialog.showModal();
});
document.querySelector("#close-schedule-management").addEventListener(
  "click",
  () => elements.scheduleManagementDialog.close()
);
document.querySelector("#schedule-management-list").addEventListener(
  "click",
  handleScheduleManagementAction
);
document.querySelector("#cancel-schedule-dialog").addEventListener("click", () => elements.scheduleDialog.close());
document.querySelector("#close-schedule-dialog").addEventListener("click", () => elements.scheduleDialog.close());
elements.scheduleForm.addEventListener("submit", submitSchedule);
document.querySelector("#weekly-schedule").addEventListener("click", (event) => {
  const attendanceButton = event.target.closest("[data-attendance-schedule]");
  if (!attendanceButton) return;
  const item = data.schedule.find(
    (row) => row.id === Number(attendanceButton.dataset.attendanceSchedule)
  );
  if (item) openAttendanceDialog(item);
});
elements.attendanceForm.addEventListener("submit", saveAttendance);
elements.attendanceForm.elements.date.addEventListener("change", (event) => {
  const record = attendanceFor(attendanceScheduleId, event.target.value);
  selectAttendanceStatus(record ? record.status : "unrecorded");
  elements.attendanceError.textContent = "";
});
document.querySelector("#cancel-attendance-dialog").addEventListener(
  "click",
  () => elements.attendanceDialog.close()
);
document.querySelector("#close-attendance-dialog").addEventListener(
  "click",
  () => elements.attendanceDialog.close()
);
document.querySelector("#subject-material-files").addEventListener(
  "change",
  handleSubjectMaterialFiles
);
document.querySelector("#save-subject-materials").addEventListener(
  "click",
  handleSaveSubjectMaterials
);
document.querySelector("#cancel-subject-materials").addEventListener(
  "click",
  clearPendingSubjectMaterials
);
document.querySelector("#subject-material-list").addEventListener(
  "click",
  handleSubjectMaterialAction
);
elements.attendanceDialog.addEventListener("close", () => {
  releaseSubjectMaterialObjectUrls();
  clearPendingSubjectMaterials();
});
elements.studyForm.addEventListener("submit", submitStudy);
elements.subjectGoalForm.addEventListener("submit", submitSubjectGoal);
document.querySelector("#subject-goal-summary").addEventListener("click", handleSubjectGoalAction);
document.querySelector("#cancel-subject-goal-edit").addEventListener("click", resetSubjectGoalForm);
document.querySelector("#study-record-list").addEventListener("click", handleStudyRecordAction);
document.querySelector("#cancel-study-edit").addEventListener("click", resetStudyForm);
document.querySelector("#study-date-filter").addEventListener("change", renderStudy);
document.querySelector("#study-subject-filter").addEventListener("input", renderStudy);
document.querySelector("#clear-study-filters").addEventListener("click", () => {
  document.querySelector("#study-date-filter").value = "";
  document.querySelector("#study-subject-filter").value = "";
  renderStudy();
});
elements.reasonForm.addEventListener("submit", submitReason);
document.querySelector("#reason-record-list").addEventListener("click", handleReasonRecordAction);
document.querySelector("#cancel-reason-edit").addEventListener("click", resetReasonForm);
elements.deadlineForm.addEventListener("submit", submitDeadline);
document.querySelector("#panel-deadlines").addEventListener("click", handleDeadlineAction);
document.querySelector("#cancel-deadline-edit").addEventListener("click", resetDeadlineForm);
document.querySelector("#export-button").addEventListener("click", exportData);
document.querySelector("#import-file").addEventListener("change", (event) => {
  importData(event.target.files[0]);
});

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  document.querySelector("#install-button").hidden = false;
});
document.querySelector("#install-button").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  document.querySelector("#install-button").hidden = true;
});

try {
  data = loadData();
  renderAll();
  resetStudyForm();
  resetReasonForm();
  resetDeadlineForm();
} catch (error) {
  data = emptyData();
  document.querySelectorAll("button, input, select").forEach((control) => {
    control.disabled = true;
  });
  showStatus(error.message, "error");
}

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((error) => {
      showStatus(`오프라인 설치 기능을 준비하지 못했습니다. ${error.message}`, "error");
    });
  });
}
