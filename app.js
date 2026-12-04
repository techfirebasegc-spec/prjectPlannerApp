import {
  addDoc, collection, collectionGroup, deleteDoc, doc, getDocs, getDoc, limit, onSnapshot,
  orderBy, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch
} from "firebase/firestore";
import { GoogleAuthProvider, reauthenticateWithPopup, signInWithPopup } from "firebase/auth";
import { auth, db } from "./firebase.js";
import { formatBusinessId, highestBusinessIdSequence } from "./business-ids.js";
import { getAuthenticatedPlannerUser, signOutUser, updatePlannerProfile } from "./auth.js";
import { validateTaskBreakdownPatch, wouldCreateDependencyCycle } from "./task-breakdown.js";
import { buildSprintCatalog, normalizeSprintDate, taskBelongsToSprint } from "./sprint-catalog.js";

(() => {
  "use strict";

  const COLUMN_KEYS = ["todo", "inprogress", "done"];
  const BOOTSTRAP_ADMIN_UID = "UosH0j7JVLYCKYwTYOeAJXqk7Ge2";
  const STORAGE_KEYS = {
    statusMap: "cliniqPlanner.statusMap.v1",
    preferences: "cliniqPlanner.preferences.v1",
    panelWidths: "cliniqPlanner.panelWidths.v1"
  };

  const appState = {
    allTasks: [],
    userStories: [],
    memberDirectory: [],
    filteredTasks: [],
    listPage: 1,
    listPageSize: 10,
    sprintCatalog: [],
    sprints: [],
    sprintSnapshots: {},
    sprintSnapshotLoads: {},
    unsubscribeSprints: null,
    editingSprintId: null,
    filters: {
      pi: "all",
      sprint: "all",
      feature: "all",
      assignee: "all",
      status: "all",
      priority: "all",
      quick: new Set(),
      search: ""
    },
    sortBy: "default",
    listSort: { key: "default", direction: "asc" },
    selectedTaskIds: new Set(),
    activeView: "dashboard",
    calendarMonth: "",
    planningSprintInitialized: false,
    wipLimits: { todo: null, inprogress: null, done: null },
    dragTaskId: null,
    hierarchy: {},
    charts: { burndown: null, velocity: null, dashboardBurndown: null, dashboardVelocity: null, sprintBurndown: null },
    user: null,
    unsubscribeTasks: null,
    unsubscribeTaskUpdatesFeed: null,
    unsubscribeViewedTaskUpdates: null,
    unsubscribeViewedTaskAttachments: null,
    updatesFilterMode: "all",
    taskUpdates: [],
    taskUpdatesFallbackProjectId: null,
    unsubscribeStories: null,
    editingStoryId: null,
    showArchivedStories: false,
    storyViewMode: "list",
    expandedStoryTaskIds: new Set(),
    unsubscribeProjects: null,
    unsubscribeOwnedProjects: null,
    unsubscribeUserProjectPointers: null,
    unsubscribeMembers: null,
    projects: [],
    ownedProjects: [],
    memberProjects: [],
    pointerProjects: [],
    adminProjects: [],
    isAdmin: false,
    unsubscribeAdminProjects: null,
    programIncrements: [],
    features: [],
    unsubscribePlanning: null,
    activeProjectId: "default",
    editingTaskId: null,
    viewedTaskId: null,
    selectedMember: null,
    editingProjectId: null
  };

  const els = {
    piFilter: document.getElementById("piFilter"),
    sprintFilter: document.getElementById("sprintFilter"),
    featureFilter: document.getElementById("featureFilter"),
    assigneeFilter: document.getElementById("assigneeFilter"),
    statusFilter: document.getElementById("statusFilter"),
    resetFiltersBtn: document.getElementById("resetFiltersBtn"),
    sortBy: document.getElementById("sortBy"),
    todoLimit: document.getElementById("todoLimit"),
    inprogressLimit: document.getElementById("inprogressLimit"),
    doneLimit: document.getElementById("doneLimit"),
    searchInput: document.getElementById("searchInput"),
    totalTasks: document.getElementById("totalTasks"),
    completedPercent: document.getElementById("completedPercent"),
    inProgressCount: document.getElementById("inProgressCount"),
    todoStat: document.getElementById("todoStat"),
    progressLabel: document.getElementById("progressLabel"),
    progressBar: document.getElementById("progressBar"),
    todoList: document.getElementById("todoList"),
    inprogressList: document.getElementById("inprogressList"),
    doneList: document.getElementById("doneList"),
    todoCount: document.getElementById("todoCount"),
    inprogressCount: document.getElementById("inprogressCount"),
    doneCount: document.getElementById("doneCount"),
    todoColumn: document.querySelector('.column[data-status="todo"]'),
    inprogressColumn: document.querySelector('.column[data-status="inprogress"]'),
    doneColumn: document.querySelector('.column[data-status="done"]'),
    logoutBtn: document.getElementById("logoutBtn"),
    appShell: document.querySelector(".app-shell"),
    topbarOverviewBtn: document.getElementById("topbarOverviewBtn"),
    currentUserName: document.getElementById("currentUserName"),
    accountMenuBtn: document.getElementById("accountMenuBtn"),
    accountMenu: document.getElementById("accountMenu"),
    settingsBtn: document.getElementById("settingsBtn"),
    projectSelect: document.getElementById("projectSelect"),
    newProjectBtn: document.getElementById("newProjectBtn"),
    editProjectBtn: document.getElementById("editProjectBtn"),
    archiveProjectBtn: document.getElementById("archiveProjectBtn"),
    modal: document.getElementById("taskModal"),
    modalTitle: document.getElementById("modalTitle"),
    modalBody: document.getElementById("modalBody"),
    closeModal: document.getElementById("closeModal"),
    editTaskBtn: document.getElementById("editTaskBtn"),
    copyTaskBtn: document.getElementById("copyTaskBtn"),
    deleteTaskBtn: document.getElementById("deleteTaskBtn"),
    taskStatusSelect: document.getElementById("taskStatusSelect"),
    taskUpdatesPanel: document.getElementById("taskUpdatesPanel"),
    saveStatusBtn: document.getElementById("saveStatusBtn"),
    newTaskBtn: document.getElementById("newTaskBtn"),
    taskEditorModal: document.getElementById("taskEditorModal"),
    taskEditorForm: document.getElementById("taskEditorForm"),
    closeTaskEditor: document.getElementById("closeTaskEditor"),
    cancelTaskEditor: document.getElementById("cancelTaskEditor"),
    saveTaskBtn: document.getElementById("saveTaskBtn"),
    taskEditorError: document.getElementById("taskEditorError"),
    newTaskName: document.getElementById("newTaskName"),
    projectEditorModal: document.getElementById("projectEditorModal"),
    projectEditorForm: document.getElementById("projectEditorForm"),
    closeProjectEditor: document.getElementById("closeProjectEditor"),
    cancelProjectEditor: document.getElementById("cancelProjectEditor"),
    saveProjectBtn: document.getElementById("saveProjectBtn"),
    projectEditorError: document.getElementById("projectEditorError"),
    newProjectName: document.getElementById("newProjectName"),
    membersBtn: document.getElementById("membersBtn"),
    adminUsersBtn: document.getElementById("adminUsersBtn"),
    adminUsersModal: document.getElementById("adminUsersModal"),
    closeAdminUsers: document.getElementById("closeAdminUsers"),
    adminInviteForm: document.getElementById("adminInviteForm"),
    saveAdminInviteBtn: document.getElementById("saveAdminInviteBtn"),
    adminProjectAccessForm: document.getElementById("adminProjectAccessForm"),
    adminAccessUserSelect: document.getElementById("adminAccessUserSelect"),
    adminAccessProjectSelect: document.getElementById("adminAccessProjectSelect"),
    adminUsersError: document.getElementById("adminUsersError"),
    adminUserList: document.getElementById("adminUserList"),
    membersModal: document.getElementById("membersModal"),
    closeMembers: document.getElementById("closeMembers"),
    memberForm: document.getElementById("memberForm"),
    memberSelect: document.getElementById("memberSelect"),
    saveMemberBtn: document.getElementById("saveMemberBtn"),
    memberError: document.getElementById("memberError"),
    memberList: document.getElementById("memberList"),
    dashboardViewBtn: document.getElementById("dashboardViewBtn"),
    dashboardView: document.getElementById("dashboardView"),
    dashboardTasks: document.getElementById("dashboardTasks"),
    viewAllTasksBtn: document.getElementById("viewAllTasksBtn"),
    dashboardVelocityChart: document.getElementById("dashboardVelocityChart"),
    dashboardBurndownChart: document.getElementById("dashboardBurndownChart"),
    dashboardBurndownSubtitle: document.getElementById("dashboardBurndownSubtitle"),
    dashboardUpdates: document.getElementById("dashboardUpdates"),
    portfolioHero: document.getElementById("portfolioHero"),
    overviewStats: document.getElementById("overviewStats"),
    boardViewBtn: document.getElementById("boardViewBtn"),
    listViewBtn: document.getElementById("listViewBtn"),
    insightsViewBtn: document.getElementById("insightsViewBtn"),
    knowledgeViewBtn: document.getElementById("knowledgeViewBtn"),
    knowledgeView: document.getElementById("knowledgeView"),
    storiesViewBtn: document.getElementById("storiesViewBtn"),
    sprintPlanningViewBtn: document.getElementById("sprintPlanningViewBtn"),
    sprintPlanningView: document.getElementById("sprintPlanningView"),
    planningSprintSelect: document.getElementById("planningSprintSelect"),
    sprintForm: document.getElementById("sprintForm"),
    sprintRecordId: document.getElementById("sprintRecordId"),
    sprintNameInput: document.getElementById("sprintNameInput"),
    sprintGoalInput: document.getElementById("sprintGoalInput"),
    sprintStartInput: document.getElementById("sprintStartInput"),
    sprintEndInput: document.getElementById("sprintEndInput"),
    sprintCapacityInput: document.getElementById("sprintCapacityInput"),
    sprintMemberCapacityToggle: document.getElementById("sprintMemberCapacityToggle"),
    sprintMemberCapacityInputs: document.getElementById("sprintMemberCapacityInputs"),
    sprintStatusInput: document.getElementById("sprintStatusInput"),
    sprintFormTitle: document.getElementById("sprintFormTitle"),
    sprintFormError: document.getElementById("sprintFormError"),
    sprintSaveBtn: document.getElementById("sprintSaveBtn"),
    sprintCancelBtn: document.getElementById("sprintCancelBtn"),
    sprintRecords: document.getElementById("sprintRecords"),
    sprintCount: document.getElementById("sprintCount"),
    planningSprintStats: document.getElementById("planningSprintStats"),
    sprintCalendarModal: document.getElementById("sprintCalendarModal"),
    closeSprintCalendarModal: document.getElementById("closeSprintCalendarModal"),
    sprintCalendarModalTitle: document.getElementById("sprintCalendarModalTitle"),
    sprintCalendarModalSubtitle: document.getElementById("sprintCalendarModalSubtitle"),
    sprintCalendarModalSchedule: document.getElementById("sprintCalendarModalSchedule"),
    sprintCalendarModalGrid: document.getElementById("sprintCalendarModalGrid"),
    planningBacklogCount: document.getElementById("planningBacklogCount"),
    planningSprintCount: document.getElementById("planningSprintCount"),
    planningBacklogList: document.getElementById("planningBacklogList"),
    planningSprintList: document.getElementById("planningSprintList"),
    planningRiskPanel: document.getElementById("planningRiskPanel"),
    sprintExecutionBoard: document.getElementById("sprintExecutionBoard"),
    sprintBurndownSummary: document.getElementById("sprintBurndownSummary"),
    sprintBurndownChart: document.getElementById("sprintBurndownChart"),
    sprintBurndownNote: document.getElementById("sprintBurndownNote"),
    newStoryBtn: document.getElementById("newStoryBtn"),
    storyEditorModal: document.getElementById("storyEditorModal"),
    storyEditorForm: document.getElementById("storyEditorForm"),
    storyEditorTitle: document.getElementById("storyEditorTitle"),
    storyTitleInput: document.getElementById("storyTitleInput"),
    storyDescriptionInput: document.getElementById("storyDescriptionInput"),
    storyCriteriaInput: document.getElementById("storyCriteriaInput"),
    storyOwnerInput: document.getElementById("storyOwnerInput"),
    storyPiInput: document.getElementById("storyPiInput"),
    storyFeatureInput: document.getElementById("storyFeatureInput"),
    storyStartDateInput: document.getElementById("storyStartDateInput"),
    storyEndDateInput: document.getElementById("storyEndDateInput"),
    storyEditorError: document.getElementById("storyEditorError"),
    saveStoryBtn: document.getElementById("saveStoryBtn"),
    cancelStoryEditor: document.getElementById("cancelStoryEditor"),
    closeStoryEditor: document.getElementById("closeStoryEditor"),
    storiesView: document.getElementById("storiesView"),
    storiesGrid: document.getElementById("storiesGrid"),
    toggleArchivedStoriesBtn: document.getElementById("toggleArchivedStoriesBtn"),
    storiesSummary: document.getElementById("storiesSummary"),
    taskUserStoryInput: document.getElementById("taskUserStoryInput"),
    profileViewBtn: document.getElementById("profileViewBtn"),
    boardView: document.getElementById("boardView"),
    listView: document.getElementById("listView"),
    taskTableBody: document.getElementById("taskTableBody"),
    listPagination: document.getElementById("listPagination"),
    listSummary: document.getElementById("listSummary"),
    selectAllTasks: document.getElementById("selectAllTasks"),
    archiveSelectedTasksBtn: document.getElementById("archiveSelectedTasksBtn"),
    bulkTaskStatus: document.getElementById("bulkTaskStatus"),
    applyBulkStatusBtn: document.getElementById("applyBulkStatusBtn"),
    insightsView: document.getElementById("insightsView"),
    profileView: document.getElementById("profileView"),
    profileFirstName: document.getElementById("profileFirstName"),
    profileLastName: document.getElementById("profileLastName"),
    profileDisplayName: document.getElementById("profileDisplayName"),
    profileAvatarInitials: document.getElementById("profileAvatarInitials"),
    profileEmail: document.getElementById("profileEmail"),
    profileUid: document.getElementById("profileUid"),
    profileProject: document.getElementById("profileProject"),
    profileRole: document.getElementById("profileRole"),
    profileForm: document.getElementById("profileForm"),
    profileFirstNameInput: document.getElementById("profileFirstNameInput"),
    profileLastNameInput: document.getElementById("profileLastNameInput"),
    saveProfileBtn: document.getElementById("saveProfileBtn"),
    profileError: document.getElementById("profileError"),
    profileAccessList: document.getElementById("profileAccessList"),
    calendarMonth: document.getElementById("calendarMonth"),
    sprintLegend: document.getElementById("sprintLegend"),
    sprintCalendar: document.getElementById("sprintCalendar"),
    reportSprintTitle: document.getElementById("reportSprintTitle"),
    reportSprintSubtitle: document.getElementById("reportSprintSubtitle"),
    reportCompletion: document.getElementById("reportCompletion"),
    reportCompletionBar: document.getElementById("reportCompletionBar"),
    reportProgressSummary: document.getElementById("reportProgressSummary"),
    remainingPoints: document.getElementById("remainingPoints"),
    reportStatusBreakdown: document.getElementById("reportStatusBreakdown"),
    reportEffortCompletion: document.getElementById("reportEffortCompletion"),
    velocityEmpty: document.getElementById("velocityEmpty"),
    committedPoints: document.getElementById("committedPoints"),
    completedPoints: document.getElementById("completedPoints"),
    spilloverTasks: document.getElementById("spilloverTasks"),
    overdueOpen: document.getElementById("overdueOpen"),
    velocityChart: document.getElementById("velocityChart"),
    piViewBtn: document.getElementById("piViewBtn"),
    featuresViewBtn: document.getElementById("featuresViewBtn"),
    piManagementView: document.getElementById("piManagementView"),
    featuresManagementView: document.getElementById("featuresManagementView"),
    piForm: document.getElementById("piForm"),
    piRecordId: document.getElementById("piRecordId"),
    piFormTitle: document.getElementById("piFormTitle"),
    piNameInput: document.getElementById("piNameInput"),
    piDescriptionInput: document.getElementById("piDescriptionInput"),
    piStartInput: document.getElementById("piStartInput"),
    piEndInput: document.getElementById("piEndInput"),
    piStatusInput: document.getElementById("piStatusInput"),
    piFormError: document.getElementById("piFormError"),
    piSaveBtn: document.getElementById("piSaveBtn"),
    piCancelBtn: document.getElementById("piCancelBtn"),
    piRecords: document.getElementById("piRecords"),
    piCount: document.getElementById("piCount"),
    piSearchInput: document.getElementById("piSearchInput"),
    featureForm: document.getElementById("featureForm"),
    featureRecordId: document.getElementById("featureRecordId"),
    featureFormTitle: document.getElementById("featureFormTitle"),
    featureNameInput: document.getElementById("featureNameInput"),
    featurePIInput: document.getElementById("featurePIInput"),
    featureDescriptionInput: document.getElementById("featureDescriptionInput"),
    featureOwnerInput: document.getElementById("featureOwnerInput"),
    featurePriorityInput: document.getElementById("featurePriorityInput"),
    featureStatusInput: document.getElementById("featureStatusInput"),
    featureFormError: document.getElementById("featureFormError"),
    featureSaveBtn: document.getElementById("featureSaveBtn"),
    featureCancelBtn: document.getElementById("featureCancelBtn"),
    featureRecords: document.getElementById("featureRecords"),
    featureCount: document.getElementById("featureCount"),
    featureSearchInput: document.getElementById("featureSearchInput"),
    featurePIFilter: document.getElementById("featurePIFilter"),
    reconcilePlanningBtn: document.getElementById("reconcilePlanningBtn"),
    taskPIInput: document.getElementById("taskPIInput"),
    taskFeatureInput: document.getElementById("taskFeatureInput"),
    taskSprintInput: document.getElementById("taskSprintInput")
  };


  function planningCollection(kind) {
    const defaultName = kind === "pi" ? "plannerProgramIncrements" : "plannerFeatures";
    const projectName = kind === "pi" ? "programIncrements" : "features";
    return appState.activeProjectId === "default"
      ? collection(db, defaultName)
      : collection(db, "plannerProjects", appState.activeProjectId, projectName);
  }

  function planningReference(kind, id) {
    return doc(planningCollection(kind), id);
  }
  async function allocateBusinessCode(collectionRef, entityType) {
    const sequenceRef = appState.activeProjectId === "default"
      ? doc(db, "plannerSequences", entityType)
      : doc(db, "plannerProjects", appState.activeProjectId, "sequences", entityType);
    const sequenceSnapshot = await getDoc(sequenceRef);
    let initialHighWater = 0;
    if (!sequenceSnapshot.exists()) {
      // Web SDK transactions cannot read a CollectionReference. Inspect legacy
      // records before the transaction; concurrent initial writers are serialized
      // by the sequence document transaction below.
      const existing = await getDocs(collectionRef);
      initialHighWater = highestBusinessIdSequence(entityType, existing.docs.map((item) => item.data()));
    }
    let code = "";
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(sequenceRef);
      const lastAllocated = Math.max(
        Number(snapshot.exists() ? snapshot.data().lastAllocated : 0) || 0,
        initialHighWater
      );
      const next = lastAllocated + 1;
      code = formatBusinessId(entityType, next);
      transaction.set(sequenceRef, { entityType, lastAllocated: next, updatedAt: serverTimestamp() }, { merge: true });
    });
    return code;
  }

  async function createRecordWithBusinessCode(collectionRef, entityType, data, documentId = null) {
    const recordRef = documentId ? doc(collectionRef, documentId) : doc(collectionRef);
    const code = await allocateBusinessCode(collectionRef, entityType);
    await setDoc(recordRef, { ...data, code });
    return { id: recordRef.id, code };
  }

  function sprintCollection() {
    return appState.activeProjectId === "default" ? collection(db, "plannerSprints") : collection(db, "plannerProjects", appState.activeProjectId, "sprints");
  }
  function sprintReference(id) { return doc(sprintCollection(), id); }
  function loadSprints() {
    if (appState.unsubscribeSprints) appState.unsubscribeSprints();
    appState.sprints = [];
    appState.unsubscribeSprints = onSnapshot(sprintCollection(), (snapshot) => {
      appState.sprints = snapshot.docs.map((item) => {
        const data = item.data();
        return { id: item.id, ...data, startDate: normalizeSprintDate(data.startDate), endDate: normalizeSprintDate(data.endDate) };
      }).filter((item) => item.archived !== true)
        .sort((a,b) => String(a.startDate || "").localeCompare(String(b.startDate || "")) || String(a.name || "").localeCompare(String(b.name || "")));
      refreshNormalizedTasksFromCatalog();
      populateCalendarMonthOptions();
      refreshPlanningSelectors();
      recordDailySprintSnapshots();
      renderSprintRecords(); renderSprintPlanning(); applyFiltersAndRender();
      if (els.sprintMemberCapacityInputs && !els.sprintMemberCapacityInputs.children.length) renderSprintMemberCapacityInputs();
    }, (error) => {
      console.error("Could not load sprints", error); appState.sprints = [];
      refreshNormalizedTasksFromCatalog(); populateCalendarMonthOptions();
      renderSprintRecords("Unable to load sprint metadata. Check Firestore rules and project membership."); renderSprintPlanning(); applyFiltersAndRender();
    });
  }
  function renderSprintRecords(errorMessage = "") {
    if (!els.sprintRecords) return;
    if (els.sprintCount) els.sprintCount.textContent = appState.sprints.length + " sprint" + (appState.sprints.length === 1 ? "" : "s");
    if (errorMessage || !appState.sprints.length) {
      els.sprintRecords.innerHTML = '<div class="planning-empty"><strong>' + (errorMessage ? "Sprints unavailable" : "No sprints configured") + '</strong>' + escapeHtml(errorMessage || "Create a sprint to set its goal, dates, and capacity.") + '</div>'; return;
    }
    els.sprintRecords.innerHTML = appState.sprints.map((sprint) => {
      const tasks = appState.allTasks.filter((task) => taskBelongsToSprint(task, sprint) && !task.archived);
      const points = tasks.reduce((sum, task) => sum + (Number(task.raw?.storyPoints ?? task.raw?.points ?? task.raw?.estimate ?? task.storyPoints) || 0), 0);
      return '<article class="planning-record"><div class="planning-record-main"><div class="planning-record-title"><span class="planning-record-code">' + escapeHtml(sprint.code || "ID pending") + '</span><h4>' + escapeHtml(sprint.name) + '</h4><span class="planning-status ' + escapeHtml(statusClass(sprint.status)) + '">' + escapeHtml(String(sprint.status || "PLANNED").replaceAll("_", " ")) + '</span></div><p class="planning-record-description">' + escapeHtml(sprint.goal || "No sprint goal added.") + '</p><div class="planning-record-meta"><span>Dates: <strong>' + escapeHtml(sprint.startDate || "—") + ' → ' + escapeHtml(sprint.endDate || "—") + '</strong></span><span>Capacity: <strong>' + escapeHtml(String(sprint.capacity || 0)) + ' points</strong></span><span><strong>' + tasks.length + '</strong> tasks</span><span><strong>' + points + '</strong> points committed</span></div></div><div class="planning-record-actions"><button type="button" data-edit-sprint="' + escapeHtml(sprint.id) + '">Edit</button><button type="button" data-archive-sprint="' + escapeHtml(sprint.id) + '">Archive</button></div></article>';
    }).join("");
    els.sprintRecords.querySelectorAll("[data-edit-sprint]").forEach((b) => b.addEventListener("click", () => editSprint(b.dataset.editSprint)));
    els.sprintRecords.querySelectorAll("[data-archive-sprint]").forEach((b) => b.addEventListener("click", () => archiveSprint(b.dataset.archiveSprint)));
  }
  function resetSprintForm() {
    appState.editingSprintId = null; if (!els.sprintForm) return; els.sprintForm.reset(); els.sprintRecordId.value = "";
    els.sprintStatusInput.value = "PLANNED"; els.sprintFormTitle.textContent = "Create a sprint"; els.sprintSaveBtn.textContent = "Create sprint"; els.sprintFormError.textContent = "";
    renderSprintMemberCapacityInputs();
  }
  function collectSprintMemberCapacities() {
    const fields = els.sprintMemberCapacityInputs?.querySelectorAll("[data-member-capacity]") || [];
    const capacities = {};
    for (const field of fields) {
      const uid = String(field.dataset.memberCapacity || "").trim();
      const value = String(field.value || "").trim();
      if (!uid || !value) continue;
      const points = Number(value);
      if (!Number.isFinite(points) || points < 0 || points > 10000) return null;
      capacities[uid] = points;
    }
    return capacities;
  }

  async function renderSprintMemberCapacityInputs(savedCapacities = {}) {
    const root = els.sprintMemberCapacityInputs;
    if (!root) return;
    const token = String(appState.editingSprintId || "new");
    root.dataset.capacityToken = token;
    root.innerHTML = '<p class="sprint-member-capacity-empty">Loading project members…</p>';
    try {
      const members = await fetchAssignableMembers();
      if (root.dataset.capacityToken !== token) return;
      const existing = collectSprintMemberCapacities() || {};
      const values = { ...savedCapacities, ...existing };
      if (!members.length) {
        root.innerHTML = '<p class="sprint-member-capacity-empty">No project members are available for individual capacity.</p>';
        return;
      }
      root.innerHTML = members.map((member) => {
        const uid = String(member.uid || "").trim();
        const value = Number(values[uid]);
        const capacity = Number.isFinite(value) ? String(value) : "";
        const name = String(member.displayName || "Unnamed member");
        return '<label class="sprint-member-capacity-row"><span title="' + escapeHtml(name) + '">' + escapeHtml(name) + '</span><input type="number" min="0" max="10000" step="0.5" inputmode="decimal" placeholder="Points" value="' + escapeHtml(capacity) + '" data-member-capacity="' + escapeHtml(uid) + '" aria-label="Individual capacity for ' + escapeHtml(name) + '"></label>';
      }).join("");
    } catch (error) {
      console.error("Could not load project members for individual capacity", error);
      if (root.dataset.capacityToken === token) root.innerHTML = '<p class="sprint-member-capacity-empty">Individual capacity is unavailable because project members could not be loaded.</p>';
    }
  }

  function toggleSprintMemberCapacity() {
    const section = els.sprintMemberCapacityToggle?.closest(".sprint-member-capacity");
    if (!section) return;
    const expanded = section.classList.contains("is-collapsed");
    section.classList.toggle("is-collapsed", !expanded);
    els.sprintMemberCapacityToggle.setAttribute("aria-expanded", String(expanded));
    const label = els.sprintMemberCapacityToggle.querySelector(".sr-only");
    if (label) label.textContent = expanded ? "Hide individual capacity" : "Show individual capacity";
  }

  function openSprintCalendarModal() {
    if (!els.sprintCalendarModal) return;
    const selected = els.planningSprintSelect?.value || "all";
    const sprints = appState.sprints.filter((sprint) => sprint.startDate && sprint.endDate && (selected === "all" || sprint.name === selected));
    els.sprintCalendarModalTitle.textContent = selected === "all" ? "All sprint dates" : `${selected} dates`;
    els.sprintCalendarModalSubtitle.textContent = selected === "all" ? "Configured sprint windows for this project." : "Start and end dates for the selected sprint.";
    els.sprintCalendarModalSchedule.innerHTML = sprints.length
      ? sprints.map((sprint) => '<article><strong>' + escapeHtml(sprint.name || "Unnamed sprint") + '</strong><span>' + escapeHtml(sprint.startDate) + ' → ' + escapeHtml(sprint.endDate) + '</span></article>').join("")
      : '<p class="sprint-calendar-modal-empty">No sprint dates are configured for this selection.</p>';
    renderSprintCalendarModalMonths(sprints);
    els.sprintCalendarModal.classList.add("is-open");
    els.sprintCalendarModal.setAttribute("aria-hidden", "false");
    els.closeSprintCalendarModal?.focus();
  }

  function closeSprintCalendarModal() {
    if (!els.sprintCalendarModal) return;
    els.sprintCalendarModal.classList.remove("is-open");
    els.sprintCalendarModal.setAttribute("aria-hidden", "true");
    document.getElementById("sprintDatesMetric")?.focus();
  }

  function renderSprintCalendarModalMonths(sprints) {
    const root = els.sprintCalendarModalGrid;
    if (!root) return;
    root.innerHTML = "";
    if (!sprints.length) return;
    const monthKeys = new Set();
    sprints.forEach((sprint) => {
      const start = new Date(`${sprint.startDate}T00:00:00`);
      const end = new Date(`${sprint.endDate}T00:00:00`);
      for (let cursor = new Date(start.getFullYear(), start.getMonth(), 1); cursor <= end; cursor.setMonth(cursor.getMonth() + 1)) monthKeys.add(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`);
    });
    [...monthKeys].sort().forEach((key) => {
      const [yearText, monthText] = key.split("-");
      const year = Number(yearText), month = Number(monthText) - 1;
      const monthSection = document.createElement("section");
      monthSection.className = "sprint-calendar-modal-month";
      const title = document.createElement("h3");
      title.textContent = new Date(year, month, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
      monthSection.appendChild(title);
      const grid = document.createElement("div");
      grid.className = "sprint-calendar-modal-days";
      ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].forEach((dayName) => { const head = document.createElement("span"); head.className = "sprint-calendar-modal-day-head"; head.textContent = dayName; grid.appendChild(head); });
      const first = new Date(year, month, 1), last = new Date(year, month + 1, 0), totalCells = Math.ceil((first.getDay() + last.getDate()) / 7) * 7;
      for (let index = 0; index < totalCells; index += 1) {
        const date = new Date(year, month, index - first.getDay() + 1), cell = document.createElement("div");
        cell.className = "sprint-calendar-modal-day" + (date.getMonth() === month ? "" : " is-muted");
        const number = document.createElement("span"); number.textContent = String(date.getDate()); cell.appendChild(number);
        const matches = sprints.filter((sprint) => date >= new Date(`${sprint.startDate}T00:00:00`) && date <= new Date(`${sprint.endDate}T00:00:00`));
        matches.slice(0, 2).forEach((sprint) => { const pill = document.createElement("small"); pill.textContent = sprint.name || "Sprint"; pill.title = `${sprint.name || "Sprint"}: ${sprint.startDate} to ${sprint.endDate}`; cell.appendChild(pill); });
        if (matches.length > 2) { const extra = document.createElement("small"); extra.textContent = `+${matches.length - 2} more`; cell.appendChild(extra); }
        grid.appendChild(cell);
      }
      monthSection.appendChild(grid);
      root.appendChild(monthSection);
    });
  }

  function editSprint(id) {
    if (!planningCanEdit()) return; const s = appState.sprints.find((item) => item.id === id); if (!s) return;
    appState.editingSprintId = id; els.sprintRecordId.value = id; els.sprintNameInput.value = s.name || ""; els.sprintGoalInput.value = s.goal || "";
    els.sprintStartInput.value = s.startDate || ""; els.sprintEndInput.value = s.endDate || ""; els.sprintCapacityInput.value = s.capacity ?? 0; els.sprintStatusInput.value = s.status || "PLANNED";
    renderSprintMemberCapacityInputs(s.memberCapacities || {});
    els.sprintFormTitle.textContent = "Edit sprint"; els.sprintSaveBtn.textContent = "Save changes"; els.sprintFormError.textContent = "";
    els.sprintForm.scrollIntoView({behavior:"smooth",block:"start"});
  }
  async function saveSprint(event) {
    event.preventDefault(); if (!planningCanEdit()) { els.sprintFormError.textContent = "Your project role does not allow sprint changes."; return; }
    const name = String(els.sprintNameInput.value || "").trim(), goal = String(els.sprintGoalInput.value || "").trim();
    const startDate = els.sprintStartInput.value, endDate = els.sprintEndInput.value, capacity = Number(els.sprintCapacityInput.value), status = els.sprintStatusInput.value;
    const memberCapacities = collectSprintMemberCapacities();
    if (!name || name.length > 100) { els.sprintFormError.textContent = "Sprint name must be between 1 and 100 characters."; return; }
    if (!startDate || !endDate || endDate < startDate) { els.sprintFormError.textContent = "Choose valid dates; the end date must not precede the start date."; return; }
    if (!Number.isFinite(capacity) || capacity < 0 || capacity > 10000) { els.sprintFormError.textContent = "Capacity must be between 0 and 10,000 points."; return; }
    if (appState.sprints.some((s) => s.id !== appState.editingSprintId && s.name.toLocaleLowerCase() === name.toLocaleLowerCase())) { els.sprintFormError.textContent = "A sprint with that name already exists."; return; }
    const existing = appState.sprints.find((s) => s.id === appState.editingSprintId);
    if (existing && existing.name !== name && appState.allTasks.some((task) => taskBelongsToSprint(task, existing) && !task.archived)) {
      els.sprintFormError.textContent = "This sprint has assigned tasks. Reassign those tasks before renaming it."; return;
    }
    if (!memberCapacities) { els.sprintFormError.textContent = "Individual capacity must be between 0 and 10,000 points for each member."; return; }
    const data = {name,goal,startDate,endDate,capacity,memberCapacities,status,archived:false,updatedAt:serverTimestamp()};
    els.sprintSaveBtn.disabled = true; els.sprintFormError.textContent = "";
    try {
      if (existing) await updateDoc(sprintReference(existing.id), data);
      else await createRecordWithBusinessCode(sprintCollection(), "sprint", {...data,createdBy:appState.user.uid,createdAt:serverTimestamp()});
      resetSprintForm();
    } catch (error) { console.error("Could not save sprint",error); els.sprintFormError.textContent = "Could not save this sprint. Check your permissions and try again."; }
    finally { els.sprintSaveBtn.disabled = !planningCanEdit(); }
  }
  async function archiveSprint(id) {
    if (!planningCanEdit()) return; const s = appState.sprints.find((item) => item.id === id); if (!s) return;
    const assigned = appState.allTasks.filter((task) => taskBelongsToSprint(task, s) && !task.archived);
    const msg = assigned.length ? s.name + " has " + assigned.length + " assigned task(s). Archiving hides it from the active catalogue but preserves task assignments. Continue?" : "Archive sprint " + s.name + "?";
    if (!window.confirm(msg)) return;
    try { await updateDoc(sprintReference(id), {archived:true,updatedAt:serverTimestamp()}); if (appState.editingSprintId === id) resetSprintForm(); }
    catch (error) { console.error("Could not archive sprint",error); window.alert("Could not archive this sprint. Check your permissions and try again."); }
  }

  function planningCanEdit() {
    if (appState.isAdmin) return true;
    if (appState.activeProjectId === "default") return true;
    const project = appState.projects.find((item) => item.id === appState.activeProjectId);
    return Boolean(project && (project.role === "owner" || project.role === "editor"));
  }

  function loadPlanningRecords() {
    if (Array.isArray(appState.unsubscribePlanning)) appState.unsubscribePlanning.forEach((unsubscribe) => unsubscribe());
    const unsubscribePI = onSnapshot(planningCollection("pi"), (snapshot) => {
      appState.programIncrements = snapshot.docs.map((item) => ({ id: item.id, ...item.data() })).filter((item) => item.archived !== true)
        .sort((a, b) => String(a.startDate || "").localeCompare(String(b.startDate || "")) || String(a.name || "").localeCompare(String(b.name || "")));
      refreshNormalizedTasksFromCatalog();
      refreshPlanningSelectors();
      populatePlanningFilterOptions();
      renderProgramIncrements();
      renderFeatures();
      applyFiltersAndRender();
    }, (error) => {
      console.error("Could not load Program Increments", error);
      appState.programIncrements = [];
      refreshPlanningSelectors();
      renderProgramIncrements("Could not load Program Increments. Check project membership permissions.");
    });
    const unsubscribeFeature = onSnapshot(planningCollection("feature"), (snapshot) => {
      appState.features = snapshot.docs.map((item) => ({ id: item.id, ...item.data() })).filter((item) => item.archived !== true)
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
      refreshNormalizedTasksFromCatalog();
      refreshPlanningSelectors();
      populatePlanningFilterOptions();
      renderFeatures();
      renderProgramIncrements();
      applyFiltersAndRender();
    }, (error) => {
      console.error("Could not load Features", error);
      appState.features = [];
      refreshPlanningSelectors();
      renderFeatures("Could not load Features. Check project membership permissions.");
    });
    appState.unsubscribePlanning = [unsubscribePI, unsubscribeFeature];
  }

  function setSelectOptions(select, items, placeholder, selectedValue = "") {
    if (!select) return;
    const previous = selectedValue || select.value;
    select.replaceChildren(new Option(placeholder, ""));
    items.forEach((item) => {
      const option = new Option((item.code ? item.code + " · " : "") + item.name, item.id);
      select.add(option);
    });
    if (previous && [...select.options].some((option) => option.value === previous)) select.value = previous;
  }

  function refreshPlanningSelectors() {
    const selectedTaskPI = els.taskPIInput?.value || "";
    const selectedStoryPI = els.storyPiInput?.value || "";
    const selectedFeature = els.taskFeatureInput?.value || "";
    const selectedStoryFeature = els.storyFeatureInput?.value || "";
    const selectedFeaturePI = els.featurePIInput?.value || "";
    setSelectOptions(els.taskPIInput, appState.programIncrements, "Select a PI", selectedTaskPI);
    setSelectOptions(els.storyPiInput, appState.programIncrements, "Optional — select a PI", selectedStoryPI);
    setSelectOptions(els.featurePIInput, appState.programIncrements, "Select a PI", selectedFeaturePI);
    if (els.featurePIFilter) {
      const previousPI = els.featurePIFilter.value || "all";
      els.featurePIFilter.replaceChildren(new Option("All PIs", "all"));
      appState.programIncrements.forEach((pi) => els.featurePIFilter.add(new Option((pi.code ? pi.code + " · " : "") + pi.name, pi.id)));
      els.featurePIFilter.value = previousPI === "all" || appState.programIncrements.some((pi) => pi.id === previousPI) ? previousPI : "all";
    }
    const featureOptions = appState.features.filter((feature) => !selectedTaskPI || feature.piId === selectedTaskPI);
    const storyFeatureOptions = appState.features.filter((feature) => !selectedStoryPI || feature.piId === selectedStoryPI);
    setSelectOptions(els.taskFeatureInput, featureOptions, "Select a Feature", selectedFeature);
    setSelectOptions(els.storyFeatureInput, storyFeatureOptions, "Optional — select a Feature", selectedStoryFeature);
    if (els.taskPIInput) els.taskPIInput.disabled = !appState.programIncrements.length;
    if (els.storyPiInput) els.storyPiInput.disabled = !appState.programIncrements.length;
    if (els.featurePIInput) els.featurePIInput.disabled = !appState.programIncrements.length;
    if (els.taskFeatureInput) els.taskFeatureInput.disabled = !featureOptions.length;
    if (els.taskSprintInput) {
      const previous = els.taskSprintInput.value;
      els.taskSprintInput.replaceChildren(new Option("Backlog — no Sprint", ""));
      appState.sprints.forEach((sprint) => els.taskSprintInput.add(new Option((sprint.code ? sprint.code + " · " : "") + sprint.name, sprint.id)));
      if ([...els.taskSprintInput.options].some((option) => option.value === previous)) els.taskSprintInput.value = previous;
      else els.taskSprintInput.value = "";
    }
    if (els.storyFeatureInput) els.storyFeatureInput.disabled = !storyFeatureOptions.length;
    if (els.featureSaveBtn) els.featureSaveBtn.disabled = !planningCanEdit() || !appState.programIncrements.length;
    if (els.piSaveBtn) els.piSaveBtn.disabled = !planningCanEdit();
  }

  function refreshNormalizedTasksFromCatalog() {
    if (appState.allTasks.length) {
      appState.allTasks = normalizeRecords(appState.allTasks.map((task) => ({ id: task.id, ...task.raw }))).filter((task) => task.archived !== true);
    }
    appState.hierarchy = groupByHierarchy(appState.allTasks);
    appState.sprintCatalog = buildSprintCatalog(appState.allTasks, appState.sprints);
  }

  function populatePlanningFilterOptions() {
    const selectedPI = appState.filters.pi || els.piFilter?.value || "all";
    const selectedFeature = appState.filters.feature || els.featureFilter?.value || "all";
    const piNames = [...new Set([...appState.programIncrements.map((item) => String(item.name || "").trim()), ...collectUnique(appState.allTasks, "pi")].filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const featureNames = [...new Set([...appState.features.map((item) => String(item.name || "").trim()), ...collectUnique(appState.allTasks, "feature")].filter(Boolean))].sort((a, b) => a.localeCompare(b));
    fillSelect(els.piFilter, piNames, "All PI");
    fillSelect(els.featureFilter, featureNames, "All Features");
    els.piFilter.value = piNames.includes(selectedPI) ? selectedPI : "all";
    els.featureFilter.value = featureNames.includes(selectedFeature) ? selectedFeature : "all";
    appState.filters.pi = els.piFilter.value;
    appState.filters.feature = els.featureFilter.value;
  }

  function formatPlanningDate(value) {
    if (!value) return "Date not set";
    const parsed = new Date(value + "T00:00:00");
    return Number.isNaN(parsed.getTime()) ? value : new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(parsed);
  }

  function statusClass(value) {
    return String(value || "").toLowerCase().replace(/[^a-z]+/g, "_");
  }

  function renderProgramIncrements(errorMessage = "") {
    if (!els.piRecords) return;
    const queryText = String(els.piSearchInput?.value || "").trim().toLowerCase();
    const records = appState.programIncrements.filter((pi) => [pi.code, pi.name, pi.description, pi.status].join(" ").toLowerCase().includes(queryText));
    els.piCount.textContent = `${appState.programIncrements.length} PI${appState.programIncrements.length === 1 ? "" : "s"}`;
    if (errorMessage || !records.length) {
      els.piRecords.innerHTML = `<div class="planning-empty"><strong>${errorMessage ? "Unable to load PIs" : (queryText ? "No matching PIs" : "No Program Increments yet")}</strong>${escapeHtml(errorMessage || (queryText ? "Try another search term." : "Create a PI to establish the planning horizon for your Features."))}</div>`;
      return;
    }
    els.piRecords.innerHTML = records.map((pi) => {
      const features = appState.features.filter((feature) => feature.piId === pi.id);
      const storyCount = appState.userStories.filter((story) => story.piId === pi.id || story.pi === pi.name).length;
      const taskCount = appState.allTasks.filter((task) => task.raw.piId === pi.id || task.pi === pi.name).length;
      return `<article class="planning-record"><div class="planning-record-main"><div class="planning-record-title"><span class="planning-record-code">${escapeHtml(pi.code || "ID pending")}</span><h4>${escapeHtml(pi.name)}</h4><span class="planning-status ${statusClass(pi.status)}">${escapeHtml(String(pi.status || "PLANNED").replaceAll("_", " "))}</span></div><p class="planning-record-description">${escapeHtml(pi.description || "No description added.")}</p><div class="planning-record-meta"><span>${escapeHtml(formatPlanningDate(pi.startDate))} – ${escapeHtml(formatPlanningDate(pi.endDate))}</span><span><strong>${features.length}</strong> Features</span><span><strong>${storyCount}</strong> Stories</span><span><strong>${taskCount}</strong> Tasks</span></div></div><div class="planning-record-actions"><button type="button" data-edit-pi="${escapeHtml(pi.id)}">Edit</button><button type="button" data-delete-pi="${escapeHtml(pi.id)}" data-delete-name="${escapeHtml(pi.name)}">Archive</button></div></article>`;
    }).join("");
    els.piRecords.querySelectorAll("[data-edit-pi]").forEach((button) => button.addEventListener("click", () => editProgramIncrement(button.dataset.editPi)));
    els.piRecords.querySelectorAll("[data-delete-pi]").forEach((button) => button.addEventListener("click", () => archiveProgramIncrement(button.dataset.deletePi, button.dataset.deleteName)));
  }

  function renderFeatures(errorMessage = "") {
    if (!els.featureRecords) return;
    const queryText = String(els.featureSearchInput?.value || "").trim().toLowerCase();
    const piFilter = els.featurePIFilter?.value || "all";
    const records = appState.features.filter((feature) =>
      (piFilter === "all" || feature.piId === piFilter)
      && [feature.code, feature.name, feature.description, feature.owner, feature.status].join(" ").toLowerCase().includes(queryText));
    els.featureCount.textContent = `${appState.features.length} Feature${appState.features.length === 1 ? "" : "s"}`;
    if (errorMessage || !records.length) {
      els.featureRecords.innerHTML = `<div class="planning-empty"><strong>${errorMessage ? "Unable to load Features" : (queryText ? "No matching Features" : "No Features yet")}</strong>${escapeHtml(errorMessage || (queryText ? "Try another search term or PI." : "Create a PI first, then add Features and connect User Stories to them."))}</div>`;
      return;
    }
    els.featureRecords.innerHTML = records.map((feature) => {
      const pi = appState.programIncrements.find((item) => item.id === feature.piId);
      const stories = appState.userStories.filter((story) => story.featureId === feature.id || story.feature === feature.name);
      const tasks = appState.allTasks.filter((task) => task.raw.featureId === feature.id || task.feature === feature.name);
      const done = tasks.filter((task) => task.statusKey === "done").length;
      const progress = tasks.length ? Math.round(done / tasks.length * 100) : 0;
      return `<article class="planning-record"><div class="planning-record-main"><div class="planning-record-title"><span class="planning-record-code">${escapeHtml(feature.code || "ID pending")}</span><h4>${escapeHtml(feature.name)}</h4><span class="planning-status ${statusClass(feature.status)}">${escapeHtml(String(feature.status || "PLANNED").replaceAll("_", " "))}</span><span class="planning-status">${escapeHtml(String(feature.priority || "MEDIUM"))} priority</span></div><p class="planning-record-description">${escapeHtml(feature.description || "No description added.")}</p><div class="planning-record-meta"><span>PI: <strong>${escapeHtml(pi ? `${pi.code || "ID pending"} · ${pi.name}` : "Missing PI")}</strong></span><span>Owner: <strong>${escapeHtml(feature.owner || "Unassigned")}</strong></span><span><strong>${stories.length}</strong> Stories</span><span><strong>${tasks.length}</strong> Tasks</span><span><strong>${progress}%</strong> task completion</span></div><div class="planning-record-progress"><span style="width:${progress}%"></span></div></div><div class="planning-record-actions"><button type="button" data-edit-feature="${escapeHtml(feature.id)}">Edit</button><button type="button" data-delete-feature="${escapeHtml(feature.id)}" data-delete-name="${escapeHtml(feature.name)}">Archive</button></div></article>`;
    }).join("");
    els.featureRecords.querySelectorAll("[data-edit-feature]").forEach((button) => button.addEventListener("click", () => editFeature(button.dataset.editFeature)));
    els.featureRecords.querySelectorAll("[data-delete-feature]").forEach((button) => button.addEventListener("click", () => archiveFeature(button.dataset.deleteFeature, button.dataset.deleteName)));
  }

  function resetPIForm() {
    els.piForm.reset();
    els.piRecordId.value = "";
    els.piFormTitle.textContent = "Create a Program Increment";
    els.piSaveBtn.textContent = "Create PI";
    els.piFormError.textContent = "";
  }

  function editProgramIncrement(id) {
    const pi = appState.programIncrements.find((item) => item.id === id);
    if (!pi) return;
    els.piRecordId.value = pi.id;
    els.piNameInput.value = pi.name || "";
    els.piDescriptionInput.value = pi.description || "";
    els.piStartInput.value = pi.startDate || "";
    els.piEndInput.value = pi.endDate || "";
    els.piStatusInput.value = pi.status || "PLANNED";
    els.piFormTitle.textContent = "Edit Program Increment";
    els.piSaveBtn.textContent = "Save PI";
    els.piFormError.textContent = "";
    els.piNameInput.focus();
  }

  async function saveProgramIncrement(event) {
    event.preventDefault();
    if (!planningCanEdit()) { els.piFormError.textContent = "You have read-only access to this project."; return; }
    const id = els.piRecordId.value;
    const name = els.piNameInput.value.trim();
    const description = els.piDescriptionInput.value.trim();
    const startDate = els.piStartInput.value;
    const endDate = els.piEndInput.value;
    if (!name) { els.piFormError.textContent = "Enter a PI name."; return; }
    if (!startDate || !endDate || endDate < startDate) { els.piFormError.textContent = "Enter a valid date range; the end date must not be before the start date."; return; }
    if (appState.programIncrements.some((pi) => pi.name.toLowerCase() === name.toLowerCase() && pi.id !== id)) { els.piFormError.textContent = "A PI with this name already exists in this project."; return; }
    const previous = appState.programIncrements.find((pi) => pi.id === id);
    const data = { name, description, startDate, endDate, status: els.piStatusInput.value, archived: false, createdBy: previous?.createdBy || appState.user.uid, updatedAt: serverTimestamp() };
    els.piSaveBtn.disabled = true;
    try {
      if (id) await updateDoc(planningReference("pi", id), data);
      else await createRecordWithBusinessCode(planningCollection("pi"), "pi", { ...data, createdAt: serverTimestamp() });
      resetPIForm();
      await loadPlanningRecords();
    } catch (error) {
      console.error("Could not save Program Increment", error);
      els.piFormError.textContent = "Could not save the PI. Check project permissions and try again.";
    } finally {
      els.piSaveBtn.disabled = !planningCanEdit();
    }
  }

  async function archiveProgramIncrement(id, name) {
    if (!planningCanEdit()) return;
    const linkedFeatures = appState.features.filter((feature) => feature.piId === id);
    if (linkedFeatures.length) { window.alert("Move or archive the linked Features before archiving this PI."); return; }
    if (!window.confirm(`Archive Program Increment "${name}"? Existing task records will be preserved.`)) return;
    try {
      await updateDoc(planningReference("pi", id), { archived: true, updatedAt: serverTimestamp() });
      appState.programIncrements = appState.programIncrements.filter((pi) => pi.id !== id);
      refreshPlanningSelectors(); renderProgramIncrements(); renderFeatures();
    } catch (error) {
      console.error("Could not archive PI", error);
      window.alert("Could not archive the PI. Check project permissions and try again.");
    }
  }

  let featureOwnerLoadToken = 0;
  let featureOwnersReady = Promise.resolve();
  function resetFeatureForm() {
    els.featureForm.reset();
    els.featureRecordId.value = "";
    els.featureFormTitle.textContent = "Create a Feature";
    els.featureSaveBtn.textContent = "Create Feature";
    els.featureFormError.textContent = "";
    refreshPlanningSelectors();
    const token = ++featureOwnerLoadToken;
    els.featureSaveBtn.disabled = true;
    featureOwnersReady = populateFeatureOwners().catch((error) => {
      console.error("Could not load Feature owners", error);
      if (token === featureOwnerLoadToken) els.featureFormError.textContent = "Could not load owners. Check project membership permissions and try again.";
      return false;
    }).finally(() => {
      if (token === featureOwnerLoadToken) els.featureSaveBtn.disabled = !planningCanEdit() || !appState.programIncrements.length;
    });
  }

  function editFeature(id) {
    const feature = appState.features.find((item) => item.id === id);
    if (!feature) return;
    els.featureRecordId.value = feature.id;
    els.featureNameInput.value = feature.name || "";
    els.featurePIInput.value = feature.piId || "";
    els.featureDescriptionInput.value = feature.description || "";
    els.featurePriorityInput.value = feature.priority || "MEDIUM";
    els.featureStatusInput.value = feature.status || "PLANNED";
    els.featureFormTitle.textContent = "Edit Feature";
    els.featureSaveBtn.textContent = "Save Feature";
    els.featureFormError.textContent = "";
    const token = ++featureOwnerLoadToken;
    els.featureSaveBtn.disabled = true;
    featureOwnersReady = populateFeatureOwners(feature).catch((error) => {
      console.error("Could not load Feature owners", error);
      if (token === featureOwnerLoadToken) els.featureFormError.textContent = "Could not load owners. Check project membership permissions and try again.";
      return false;
    }).finally(() => {
      if (token === featureOwnerLoadToken) els.featureSaveBtn.disabled = !planningCanEdit() || !appState.programIncrements.length;
    });
    els.featureNameInput.focus();
  }

  async function saveFeature(event) {
    event.preventDefault();
    if (!planningCanEdit()) { els.featureFormError.textContent = "You have read-only access to this project."; return; }
    if (await featureOwnersReady === false) return;
    const id = els.featureRecordId.value;
    const name = els.featureNameInput.value.trim();
    const piId = els.featurePIInput.value;
    const pi = appState.programIncrements.find((item) => item.id === piId);
    if (!name) { els.featureFormError.textContent = "Enter a Feature name."; return; }
    if (!pi) { els.featureFormError.textContent = "Select a valid Program Increment first."; return; }
    if (appState.features.some((feature) => feature.name.toLowerCase() === name.toLowerCase() && feature.id !== id)) { els.featureFormError.textContent = "A Feature with this name already exists in this project."; return; }
    const previous = appState.features.find((feature) => feature.id === id);
    const ownerUid = els.featureOwnerInput.value;
    const selectedOwner = els.featureOwnerInput.selectedOptions[0];
    const owner = selectedOwner?.dataset.displayName || "";
    const data = { name, piId, pi: pi.name, description: els.featureDescriptionInput.value.trim(), owner, ownerUid, priority: els.featurePriorityInput.value, status: els.featureStatusInput.value, archived: false, createdBy: previous?.createdBy || appState.user.uid, updatedAt: serverTimestamp() };
    els.featureSaveBtn.disabled = true;
    try {
      if (id) await updateDoc(planningReference("feature", id), data);
      else await createRecordWithBusinessCode(planningCollection("feature"), "feature", { ...data, createdAt: serverTimestamp() });
      resetFeatureForm();
      await loadPlanningRecords();
    } catch (error) {
      console.error("Could not save Feature", error);
      els.featureFormError.textContent = "Could not save the Feature. Check project permissions and try again.";
    } finally {
      els.featureSaveBtn.disabled = !planningCanEdit() || !appState.programIncrements.length;
    }
  }

  async function archiveFeature(id, name) {
    if (!planningCanEdit()) return;
    const linkedFeature = appState.features.find((feature) => feature.id === id);
    const linkedStories = appState.userStories.filter((story) => story.featureId === id || (linkedFeature && story.feature === linkedFeature.name));
    const linkedTasks = appState.allTasks.filter((task) => task.raw.featureId === id || (linkedFeature && task.feature === linkedFeature.name));
    if (linkedStories.length || linkedTasks.length) { window.alert("This Feature still has linked User Stories or Tasks. Reassign them before archiving the Feature."); return; }
    if (!window.confirm(`Archive Feature "${name}"?`)) return;
    try {
      await updateDoc(planningReference("feature", id), { archived: true, updatedAt: serverTimestamp() });
      appState.features = appState.features.filter((feature) => feature.id !== id);
      refreshPlanningSelectors(); renderFeatures(); renderProgramIncrements();
    } catch (error) {
      console.error("Could not archive Feature", error);
      window.alert("Could not archive the Feature. Check project permissions and try again.");
    }
  }

  async function reconcileLegacyPlanningLinks() {
    if (!planningCanEdit()) {
      window.alert("You have read-only access to this project. Ask a project owner or editor to map existing records.");
      return;
    }
    if (!appState.features.length) {
      window.alert("Create PI and Feature records first. Existing text values can only be mapped when there is a unique matching Feature.");
      return;
    }
    const button = els.reconcilePlanningBtn;
    if (button) { button.disabled = true; button.textContent = "Mapping…"; }
    let storiesMapped = 0, tasksMapped = 0, skipped = 0, failed = 0;
    const featureGroups = new Map();
    appState.features.forEach((feature) => {
      const key = String(feature.name || "").trim().toLocaleLowerCase();
      if (!featureGroups.has(key)) featureGroups.set(key, []);
      featureGroups.get(key).push(feature);
    });
    const uniqueFeatureByName = (name) => {
      const matches = featureGroups.get(String(name || "").trim().toLocaleLowerCase()) || [];
      return matches.length === 1 ? matches[0] : null;
    };
    const storyFeatureMap = new Map();
    for (const story of appState.userStories) {
      const relatedTasks = appState.allTasks.filter((task) =>
        (story.id && String(task.raw.userStoryId || "") === story.id)
        || (!task.raw.userStoryId && String(task.raw.userStory || "").trim().toLocaleLowerCase() === String(story.title || "").trim().toLocaleLowerCase()));
      const taskFeatureCandidates = relatedTasks.map((task) => uniqueFeatureByName(task.raw.feature)).filter(Boolean);
      const taskFeatureIds = new Set(taskFeatureCandidates.map((feature) => feature.id));
      const inferredTaskFeature = taskFeatureIds.size === 1 ? taskFeatureCandidates[0] : null;
      const feature = appState.features.find((item) => item.id === story.featureId) || uniqueFeatureByName(story.feature) || inferredTaskFeature;
      if (!feature) { skipped++; continue; }
      storyFeatureMap.set(story.id, feature);
      const patch = {};
      if (story.featureId !== feature.id) patch.featureId = feature.id;
      if (story.feature !== feature.name) patch.feature = feature.name;
      if (story.piId !== feature.piId) patch.piId = feature.piId;
      if (story.pi !== feature.pi) patch.pi = feature.pi;
      if (Object.keys(patch).length) {
        try { await updateDoc(userStoryReference(story.id), { ...patch, updatedAt: serverTimestamp() }); storiesMapped++; }
        catch (error) { failed++; console.warn("Could not map User Story", story.id, error); }
      }
    }
    for (const task of appState.allTasks) {
      const title = String(task.raw.userStory || task.story || "").trim();
      const titleMatches = title ? appState.userStories.filter((item) => item.title?.trim().toLocaleLowerCase() === title.toLocaleLowerCase()) : [];
      const story = appState.userStories.find((item) => item.id === task.raw.userStoryId)
        || (titleMatches.length === 1 ? titleMatches[0] : null);
      if (!task.raw.userStoryId && titleMatches.length > 1) skipped++;
      const feature = (story && storyFeatureMap.get(story.id))
        || appState.features.find((item) => item.id === task.raw.featureId)
        || uniqueFeatureByName(task.raw.feature);
      if (!feature) { if (title && title !== "-") skipped++; continue; }
      const patch = {};
      if (task.raw.featureId !== feature.id) patch.featureId = feature.id;
      if (task.raw.feature !== feature.name) patch.feature = feature.name;
      if (task.raw.piId !== feature.piId) patch.piId = feature.piId;
      if (task.raw.pi !== feature.pi) patch.pi = feature.pi;
      if (story && task.raw.userStoryId !== story.id) patch.userStoryId = story.id;
      if (Object.keys(patch).length) {
        try { await updateDoc(taskReference(task.id), { ...patch, updatedAt: serverTimestamp() }); tasksMapped++; }
        catch (error) { failed++; console.warn("Could not map Task", task.id, error); }
      }
    }
    if (button) { button.disabled = !planningCanEdit(); button.textContent = "Map existing records"; }
    window.alert(`Mapping complete. User Stories updated: ${storiesMapped}. Tasks updated: ${tasksMapped}. Unmatched or ambiguous records: ${skipped}. Updates denied or failed: ${failed}. No records were deleted.`);
  }

  function onTaskStoryChange() {
    const value = String(els.taskUserStoryInput?.value || "");
    if (!value) return;
    const title = value.startsWith("legacy:") ? value.slice("legacy:".length) : "";
    const story = appState.userStories.find((item) => item.id === value)
      || appState.allTasks.map((task) => task.raw).find((raw) => String(raw.userStoryId || "") === value || (!raw.userStoryId && String(raw.userStory || "").trim() === title));
    if (!story) return;
    const descriptionField = els.taskEditorForm.elements.namedItem("userStoryDescription");
    if (descriptionField) descriptionField.value = String(story.description || story.userStoryDescription || "").trim();
    const pi = appState.programIncrements.find((item) => item.id === story.piId || item.name === story.pi);
    const feature = appState.features.find((item) => item.id === story.featureId || item.name === story.feature);
    if (pi) els.taskPIInput.value = pi.id;
    onPlanningPIChange(els.taskPIInput, els.taskFeatureInput);
    if (feature) els.taskFeatureInput.value = feature.id;
  }

  function onPlanningPIChange(select, featureSelect) {
    if (!select || !featureSelect) return;
    const current = featureSelect.value;
    const options = appState.features.filter((feature) => !select.value || feature.piId === select.value);
    setSelectOptions(featureSelect, options, "Select a Feature", current);
  }

  function bindPlanningEvents() {
    els.piViewBtn?.addEventListener("click", () => setActiveView("pis"));
    els.featuresViewBtn?.addEventListener("click", () => setActiveView("features"));
    els.piForm?.addEventListener("submit", saveProgramIncrement);
    els.sprintForm?.addEventListener("submit", saveSprint);
    els.sprintMemberCapacityToggle?.addEventListener("click", toggleSprintMemberCapacity);
    els.planningSprintStats?.addEventListener("click", (event) => {
      if (event.target.closest("#sprintDatesMetric")) openSprintCalendarModal();
    });
    els.closeSprintCalendarModal?.addEventListener("click", closeSprintCalendarModal);
    els.sprintCalendarModal?.addEventListener("click", (event) => { if (event.target === els.sprintCalendarModal) closeSprintCalendarModal(); });
    els.sprintExecutionBoard?.addEventListener("change", async (event) => {
      const control = event.target.closest("[data-execution-status]");
      if (!control || !COLUMN_KEYS.includes(control.value)) return;
      control.disabled = true;
      const taskId = control.dataset.executionStatus;
      const saved = await updateTaskStatus(taskId, control.value);
      if (saved) {
        const task = appState.allTasks.find((item) => item.id === taskId);
        if (task) { task.raw = { ...task.raw, status: statusDisplay(control.value) }; refreshNormalizedTasksFromCatalog(); applyFiltersAndRender(); }
      }
      renderSprintPlanning();
    });
    els.sprintCancelBtn?.addEventListener("click", resetSprintForm);
    els.featureForm?.addEventListener("submit", saveFeature);
    els.piCancelBtn?.addEventListener("click", resetPIForm);
    els.featureCancelBtn?.addEventListener("click", resetFeatureForm);
    els.piSearchInput?.addEventListener("input", () => renderProgramIncrements());
    els.featureSearchInput?.addEventListener("input", () => renderFeatures());
    els.featurePIFilter?.addEventListener("change", () => renderFeatures());
    els.reconcilePlanningBtn?.addEventListener("click", reconcileLegacyPlanningLinks);
    els.taskUserStoryInput?.addEventListener("change", onTaskStoryChange);
    els.taskPIInput?.addEventListener("change", () => onPlanningPIChange(els.taskPIInput, els.taskFeatureInput));
    els.storyPiInput?.addEventListener("change", () => onPlanningPIChange(els.storyPiInput, els.storyFeatureInput));
    els.taskFeatureInput?.addEventListener("change", () => {
      const feature = appState.features.find((item) => item.id === els.taskFeatureInput.value);
      if (feature) { els.taskPIInput.value = feature.piId; onPlanningPIChange(els.taskPIInput, els.taskFeatureInput); els.taskFeatureInput.value = feature.id; }
    });
    els.storyFeatureInput?.addEventListener("change", () => {
      const feature = appState.features.find((item) => item.id === els.storyFeatureInput.value);
      if (feature) { els.storyPiInput.value = feature.piId; onPlanningPIChange(els.storyPiInput, els.storyFeatureInput); els.storyFeatureInput.value = feature.id; }
    });
  }

  async function init() {
    const session = await getAuthenticatedPlannerUser();
    if (!session.user) {
      window.location.replace("login.html");
      return;
    }
    if (session.reason) {
      window.location.replace("login.html");
      return;
    }

    appState.user = session.user;
    await loadAdminStatus();
    els.currentUserName.textContent = session.user.displayName || session.user.email || "Signed-in user";
    updateAccountAvatar(els.currentUserName.textContent);
    els.newTaskBtn.addEventListener("click", () => openTaskEditor(null));
    document.querySelectorAll("[data-add-task-status]").forEach((button) => {
      button.addEventListener("click", () => openTaskEditor(null));
    });
    document.querySelectorAll(".board-mobile-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const col = tab.dataset.boardCol || "todo";
        if (els.boardView) els.boardView.dataset.mobileCol = col;
        document.querySelectorAll(".board-mobile-tab").forEach((btn) => {
          const active = btn.dataset.boardCol === col;
          btn.classList.toggle("is-active", active);
          btn.setAttribute("aria-selected", String(active));
        });
      });
    });
    document.querySelectorAll(".quick-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const key = chip.dataset.quickFilter;
        if (!key) return;
        if (appState.filters.quick.has(key)) appState.filters.quick.delete(key);
        else appState.filters.quick.add(key);
        const active = appState.filters.quick.has(key);
        chip.classList.toggle("is-active", active);
        chip.setAttribute("aria-pressed", String(active));
        applyFiltersAndRender();
      });
    });
    document.getElementById("priorityFilter")?.addEventListener("change", (event) => {
      appState.filters.priority = event.target.value || "all";
      applyFiltersAndRender();
    });
    document.getElementById("commandPaletteBtn")?.addEventListener("click", openCommandPalette);
    document.getElementById("closeCommandPalette")?.addEventListener("click", closeCommandPalette);
    document.getElementById("closeAttachmentPreview")?.addEventListener("click", closeAttachmentPreview);
    document.getElementById("attachmentPreviewModal")?.addEventListener("click", (event) => {
      if (event.target.id === "attachmentPreviewModal") closeAttachmentPreview();
    });
    document.getElementById("commandPaletteModal")?.addEventListener("click", (event) => {
      if (event.target.id === "commandPaletteModal") closeCommandPalette();
    });
    document.getElementById("commandPaletteInput")?.addEventListener("input", (event) => {
      renderCommandPaletteResults(event.target.value);
    });
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openCommandPalette();
      } else if (event.key === "Escape") {
        closeCommandPalette();
      }
    });
    loadPreferences();
    bindEvents();
    setActiveView(appState.activeView, false);
    loadProjects();
  }

  async function loadAdminStatus() {
    if (!appState.user) return;
    if (appState.user.uid === BOOTSTRAP_ADMIN_UID) {
      appState.isAdmin = true;
      return;
    }
    try {
      const access = await getDoc(doc(db, "plannerAdmins", appState.user.uid));
      appState.isAdmin = access.exists();
    } catch (error) {
      console.error("Could not load administrator access", error);
      appState.isAdmin = false;
    }
  }

  function loadProjects() {
    if (appState.unsubscribeProjects) appState.unsubscribeProjects();
    if (appState.unsubscribeOwnedProjects) appState.unsubscribeOwnedProjects();
    if (appState.unsubscribeUserProjectPointers) appState.unsubscribeUserProjectPointers();
    if (appState.unsubscribeAdminProjects) appState.unsubscribeAdminProjects();
    if (appState.isAdmin) {
      appState.unsubscribeAdminProjects = onSnapshot(collection(db, "plannerProjects"), (snapshot) => {
        appState.adminProjects = snapshot.docs.map((project) => ({ id: project.id, ...project.data(), role: "admin" }));
        syncProjects();
      }, (error) => {
        console.error("Could not load administrator projects", error);
        appState.adminProjects = [];
        syncProjects();
      });
    } else {
      appState.adminProjects = [];
    }
    const ownedProjects = query(collection(db, "plannerProjects"), where("ownerId", "==", appState.user.uid));
    appState.unsubscribeOwnedProjects = onSnapshot(ownedProjects, (snapshot) => {
      appState.ownedProjects = snapshot.docs.map((project) => ({
        id: project.id,
        ...project.data(),
        role: "owner"
      }));
      syncProjects();
    }, (error) => {
      console.error("Could not load owned projects", error);
      showProjectLoadError();
    });

    const memberships = query(collectionGroup(db, "members"), where("uid", "==", appState.user.uid));
    appState.unsubscribeProjects = onSnapshot(memberships, async (snapshot) => {
      const projects = await Promise.all(snapshot.docs.map(async (member) => {
        try {
          const projectId = member.ref.parent.parent.id;
          const project = await getDoc(doc(db, "plannerProjects", projectId));
          return project.exists() ? { id: project.id, ...project.data(), role: member.data().role } : null;
        } catch (error) {
          console.warn("Skipping an unavailable project membership", error);
          return null;
        }
      }));
      appState.memberProjects = projects.filter(Boolean);
      syncProjects();
    }, (error) => {
      console.error("Could not load projects", error);
      appState.memberProjects = [];
      syncProjects();
    });

    const pointers = collection(db, "plannerUserProjects", appState.user.uid, "projects");
    appState.unsubscribeUserProjectPointers = onSnapshot(pointers, async (snapshot) => {
      const projects = await Promise.all(snapshot.docs.map(async (pointer) => {
        try {
          const project = await getDoc(doc(db, "plannerProjects", pointer.id));
          return project.exists() ? { id: project.id, ...project.data(), role: pointer.data().role } : null;
        } catch (error) {
          console.warn("Skipping an unavailable project access record", error);
          return null;
        }
      }));
      appState.pointerProjects = projects.filter(Boolean);
      syncProjects();
    }, (error) => {
      console.error("Could not load project access", error);
      appState.pointerProjects = [];
      syncProjects();
    });
  }

  function syncProjects() {
    const byId = new Map();
    [...appState.memberProjects, ...appState.pointerProjects, ...appState.ownedProjects, ...appState.adminProjects]
      .filter((project) => project.archived !== true)
      .forEach((project) => byId.set(project.id, project));
    appState.projects = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
    populateProjectSelect();
    loadData();
  }

  function showProjectLoadError() {
    const error = document.createElement("option");
    error.value = "default";
    error.textContent = "Default Project";
    els.projectSelect.innerHTML = "";
    els.projectSelect.appendChild(error);
  }

  function populateProjectSelect() {
    const selected = appState.activeProjectId;
    els.projectSelect.innerHTML = "";
    const defaultOption = document.createElement("option");
    defaultOption.value = "default";
    defaultOption.textContent = "Default Project";
    els.projectSelect.appendChild(defaultOption);
    appState.projects.forEach((project) => {
      const option = document.createElement("option");
      option.value = project.id;
      option.textContent = project.name;
      els.projectSelect.appendChild(option);
    });
    els.projectSelect.value = appState.projects.some((project) => project.id === selected) || selected === "default" ? selected : "default";
    appState.activeProjectId = els.projectSelect.value;
    updateMembersControl();
  }

  function loadData() {
    if (appState.unsubscribeTasks) appState.unsubscribeTasks();
    if (appState.unsubscribeStories) appState.unsubscribeStories();
    if (appState.unsubscribeTaskUpdatesFeed) appState.unsubscribeTaskUpdatesFeed();
    appState.taskUpdates = [];
    appState.taskUpdatesFallbackProjectId = null;
    loadTaskUpdatesFeed();
    loadPlanningRecords();
    loadSprints();
    appState.unsubscribeStories = onSnapshot(userStoryCollection(), (snapshot) => {
      appState.userStories = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
      fetchAssignableMembers().then(() => applyFiltersAndRender()).catch((error) => { console.error("Could not resolve User Story owners", error); applyFiltersAndRender(); });
    }, (error) => {
      console.error("Could not load user stories", error);
      appState.userStories = [];
      applyFiltersAndRender();
    });
    appState.unsubscribeTasks = onSnapshot(taskCollection(), async (snapshot) => {
      const raw = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
      appState.allTasks = normalizeRecords(raw).filter((task) => task.archived !== true);
      void loadTaskUpdatesFallbackFromTasks(appState.allTasks);
      appState.selectedTaskIds = new Set([...appState.selectedTaskIds].filter((taskId) => appState.allTasks.some((task) => task.id === taskId)));
      appState.hierarchy = groupByHierarchy(appState.allTasks);
      appState.sprintCatalog = buildSprintCatalog(appState.allTasks, appState.sprints);
      recordDailySprintSnapshots();

      populateCalendarMonthOptions();
      // Populate PI/Sprint/Feature immediately; await assignee options from the
      // same directory/member source as the task editor before applying filters.
      await populateFilters(appState.allTasks);
      applyPreferencesToControls();
      setActiveView(appState.activeView, false);
      applyFiltersAndRender();
    }, (error) => {
      console.error(error);
      showLoadError();
    });
  }

  function bindEvents() {
    els.resetFiltersBtn?.addEventListener("click", resetFilters);
    els.piFilter.addEventListener("change", onFilterChange);
    els.sprintFilter.addEventListener("change", onFilterChange);
    els.featureFilter.addEventListener("change", onFilterChange);
    els.assigneeFilter.addEventListener("change", onFilterChange);
    els.statusFilter.addEventListener("change", onFilterChange);
    els.searchInput.addEventListener("input", onSearchInput);
    els.sortBy.addEventListener("change", onSortChange);
    els.selectAllTasks.addEventListener("change", toggleAllVisibleTasks);
    els.archiveSelectedTasksBtn.addEventListener("click", archiveSelectedTasks);
    els.applyBulkStatusBtn.addEventListener("click", updateSelectedTaskStatuses);
    els.dashboardUpdates?.addEventListener("click", (event) => {
      const row = event.target.closest("[data-update-task-id]");
      const task = appState.allTasks.find((item) => item.id === row?.dataset.updateTaskId);
      if (task) openTaskModal(task);
    });
    document.querySelectorAll(".list-sort-button").forEach((button) => {
      button.addEventListener("click", () => onListSort(button.dataset.listSort));
    });
    els.todoLimit.addEventListener("input", onWipLimitChange);
    els.inprogressLimit.addEventListener("input", onWipLimitChange);
    els.doneLimit.addEventListener("input", onWipLimitChange);
    els.logoutBtn.addEventListener("click", onLogoutClick);
    els.accountMenuBtn.addEventListener("click", toggleAccountMenu);
    els.settingsBtn.addEventListener("click", () => {
      closeAccountMenu();
      setActiveView("profile");
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".account-menu-wrap")) closeAccountMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeAccountMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && els.sprintCalendarModal?.classList.contains("is-open")) closeSprintCalendarModal();
    });
    els.projectSelect.addEventListener("change", onProjectChange);
    els.newProjectBtn.addEventListener("click", openProjectEditor);
    els.editProjectBtn.addEventListener("click", () => {
      const project = appState.projects.find((item) => item.id === appState.activeProjectId);
      if (project) openProjectEditor(project);
    });
    els.archiveProjectBtn.addEventListener("click", archiveActiveProject);
    els.membersBtn.addEventListener("click", openMembers);
    els.adminUsersBtn?.addEventListener("click", openAdminUsers);
    els.topbarOverviewBtn?.addEventListener("click", () => setActiveView("dashboard"));
    els.dashboardViewBtn?.addEventListener("click", () => setActiveView("dashboard"));
    els.viewAllTasksBtn?.addEventListener("click", () => setActiveView("list"));
    els.boardViewBtn.addEventListener("click", () => setActiveView("board"));
    els.listViewBtn.addEventListener("click", () => setActiveView("list"));
    els.insightsViewBtn.addEventListener("click", () => setActiveView("insights"));
    els.knowledgeViewBtn?.addEventListener("click", () => setActiveView("knowledge"));
    els.storiesViewBtn.addEventListener("click", () => setActiveView("stories"));
    els.sprintPlanningViewBtn?.addEventListener("click", () => setActiveView("sprintPlanning"));
    els.newStoryBtn.addEventListener("click", () => openStoryEditor());
    bindPlanningEvents();
    els.storiesGrid.classList.add("stories-grid-list");
    els.toggleArchivedStoriesBtn.addEventListener("click", () => {
      appState.showArchivedStories = !appState.showArchivedStories;
      els.toggleArchivedStoriesBtn.textContent = appState.showArchivedStories ? "Show active" : "Show archived";
      els.toggleArchivedStoriesBtn.setAttribute("aria-pressed", String(appState.showArchivedStories));
      renderUserStories(appState.filteredTasks);
    });
    els.storyEditorForm.addEventListener("submit", saveUserStory);
    els.cancelStoryEditor.addEventListener("click", closeStoryEditor);
    els.closeStoryEditor.addEventListener("click", closeStoryEditor);
    els.storyEditorModal.addEventListener("click", (event) => { if (event.target === els.storyEditorModal) closeStoryEditor(); });
    els.profileViewBtn.addEventListener("click", () => setActiveView("profile"));
    els.planningSprintSelect?.addEventListener("change", () => {
      appState.planningSprintInitialized = true;
      renderSprintPlanning();
    });
    [els.planningBacklogList, els.planningSprintList].forEach((list) => list?.addEventListener("change", (event) => {
      const select = event.target.closest("[data-task-sprint]");
      if (select) updateSprintAssignment(select.dataset.taskSprint, select.value);
    }));
    els.profileForm.addEventListener("submit", saveProfile);
    els.calendarMonth.addEventListener("change", onCalendarMonthChange);

    [els.todoList, els.inprogressList, els.doneList].forEach((list) => {
      list.addEventListener("dragover", onListDragOver);
      list.addEventListener("dragleave", onListDragLeave);
      list.addEventListener("drop", onListDrop);
    });

    els.closeModal.addEventListener("click", closeModal);
    els.editTaskBtn.addEventListener("click", () => {
      const task = appState.allTasks.find((item) => item.id === appState.viewedTaskId);
      if (task) openTaskEditor(task);
    });
    els.copyTaskBtn.addEventListener("click", copyViewedTask);
    els.saveStatusBtn.addEventListener("click", saveModalStatus);
    els.deleteTaskBtn.addEventListener("click", deleteViewedTask);
    els.modal.addEventListener("click", (event) => {
      if (event.target === els.modal) closeModal();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeModal();
        closeTaskEditor();
      }
    });

    els.closeTaskEditor.addEventListener("click", closeTaskEditor);
    els.cancelTaskEditor.addEventListener("click", closeTaskEditor);
    els.taskEditorModal.addEventListener("click", (event) => {
      if (event.target === els.taskEditorModal) closeTaskEditor();
    });
    els.taskEditorForm.addEventListener("submit", createTask);

    els.closeProjectEditor.addEventListener("click", closeProjectEditor);
    els.cancelProjectEditor.addEventListener("click", closeProjectEditor);
    els.projectEditorModal.addEventListener("click", (event) => {
      if (event.target === els.projectEditorModal) closeProjectEditor();
    });
    els.projectEditorForm.addEventListener("submit", createProject);
    els.closeMembers.addEventListener("click", closeMembers);
    els.membersModal.addEventListener("click", (event) => {
      if (event.target === els.membersModal) closeMembers();
    });
    els.memberForm.addEventListener("submit", addMember);
    els.memberSelect.addEventListener("change", selectMember);
    els.closeAdminUsers?.addEventListener("click", closeAdminUsers);
    els.adminUsersModal?.addEventListener("click", (event) => { if (event.target === els.adminUsersModal) closeAdminUsers(); });
    els.adminInviteForm?.addEventListener("submit", createAdminInvitation);
    els.adminProjectAccessForm?.addEventListener("submit", manageProjectAccess);
    els.adminAccessUserSelect?.addEventListener("change", renderAdminProjectRole);
    els.adminAccessProjectSelect?.addEventListener("change", renderAdminProjectRole);
    bindResizablePanels();
  }

  function bindResizablePanels() {
    const desktopQuery = window.matchMedia("(min-width: 761px)");
    let savedWidths = {};
    try {
      savedWidths = JSON.parse(localStorage.getItem(STORAGE_KEYS.panelWidths) || "{}") || {};
    } catch (error) {
      console.warn("Could not read saved panel widths", error);
    }

    document.querySelectorAll("[data-panel-resizer]").forEach((resizer) => {
      const layoutName = resizer.dataset.panelResizer;
      const layout = document.querySelector(`[data-resizable-layout="${layoutName}"]`);
      const minWidth = Number(resizer.dataset.minWidth || 40);
      const maxWidth = Number(resizer.dataset.maxWidth || 70);
      if (!layout) return;

      const setWidth = (width, persist = false) => {
        const nextWidth = Math.min(maxWidth, Math.max(minWidth, Math.round(width)));
        layout.style.setProperty("--resizable-panel-width", `${nextWidth}%`);
        resizer.setAttribute("aria-valuemin", String(minWidth));
        resizer.setAttribute("aria-valuemax", String(maxWidth));
        resizer.setAttribute("aria-valuenow", String(nextWidth));
        if (!persist) return;
        savedWidths[layoutName] = nextWidth;
        try {
          localStorage.setItem(STORAGE_KEYS.panelWidths, JSON.stringify(savedWidths));
        } catch (error) {
          console.warn("Could not save panel width", error);
        }
      };

      const storedWidth = Number(savedWidths[layoutName]);
      if (Number.isFinite(storedWidth)) setWidth(storedWidth);
      else setWidth(parseFloat(getComputedStyle(layout).getPropertyValue("--resizable-panel-width")) || 60);

      const widthFromPointer = (clientX) => {
        const bounds = layout.getBoundingClientRect();
        return ((clientX - bounds.left) / bounds.width) * 100;
      };

      resizer.addEventListener("pointerdown", (event) => {
        if (!desktopQuery.matches || event.button !== 0) return;
        event.preventDefault();
        resizer.setPointerCapture?.(event.pointerId);
        resizer.classList.add("is-resizing");
        document.body.classList.add("is-resizing-panel");
        setWidth(widthFromPointer(event.clientX));

        const finish = (pointerEvent) => {
          setWidth(widthFromPointer(pointerEvent.clientX), true);
          resizer.classList.remove("is-resizing");
          document.body.classList.remove("is-resizing-panel");
          resizer.releasePointerCapture?.(pointerEvent.pointerId);
          resizer.removeEventListener("pointermove", move);
          resizer.removeEventListener("pointerup", finish);
          resizer.removeEventListener("pointercancel", finish);
        };
        const move = (pointerEvent) => setWidth(widthFromPointer(pointerEvent.clientX));
        resizer.addEventListener("pointermove", move);
        resizer.addEventListener("pointerup", finish);
        resizer.addEventListener("pointercancel", finish);
      });

      resizer.addEventListener("keydown", (event) => {
        if (!desktopQuery.matches) return;
        const currentWidth = Number(resizer.getAttribute("aria-valuenow")) || minWidth;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          setWidth(currentWidth - 2, true);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          setWidth(currentWidth + 2, true);
        } else if (event.key === "Home") {
          event.preventDefault();
          setWidth(minWidth, true);
        } else if (event.key === "End") {
          event.preventDefault();
          setWidth(maxWidth, true);
        }
      });
    });
  }

  function taskCollection() {
    return appState.activeProjectId === "default"
      ? collection(db, "plannerTasks")
      : collection(db, "plannerProjects", appState.activeProjectId, "tasks");
  }

  function taskReference(taskId) {
    return doc(taskCollection(), taskId);
  }

  function taskUpdateCollection(taskId) {
    return collection(taskReference(taskId), "updates");
  }

  function loadTaskUpdatesFeed() {
    const activeProjectId = appState.activeProjectId;
    const updatesQuery = query(
      collectionGroup(db, "updates"),
      where("projectId", "==", activeProjectId),
      orderBy("createdAt", "desc"),
      limit(50)
    );
    appState.unsubscribeTaskUpdatesFeed = onSnapshot(updatesQuery, (snapshot) => {
      const updates = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
      if (updates.length || !appState.taskUpdates.length) {
        appState.taskUpdates = updates;
      } else {
        mergeTaskUpdatesIntoDashboard(updates);
      }
      renderDashboardUpdates();
    }, (error) => {
      console.error("Could not load task updates", error);
      appState.taskUpdates = [];
      renderDashboardUpdates("Task updates are unavailable for this project.");
    });
  }

  async function loadTaskUpdatesFallbackFromTasks(tasks) {
    const projectId = appState.activeProjectId;
    if (appState.taskUpdates.length || appState.taskUpdatesFallbackProjectId === projectId || !tasks.length) return;
    appState.taskUpdatesFallbackProjectId = projectId;
    try {
      const snapshots = await Promise.all(tasks.map((task) => getDocs(query(
        taskUpdateCollection(task.id),
        where("projectId", "==", projectId),
        orderBy("createdAt", "desc"),
        limit(50)
      ))));
      if (appState.activeProjectId !== projectId) return;
      const updates = snapshots.flatMap((snapshot) => snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
      mergeTaskUpdatesIntoDashboard(updates);
    } catch (error) {
      console.error("Could not load task updates from task histories", error);
    }
  }

  function canPostTaskUpdates() {
    return planningCanEdit();
  }

  function userStoryCollection() {
    return appState.activeProjectId === "default"
      ? collection(db, "plannerUserStories")
      : collection(db, "plannerProjects", appState.activeProjectId, "userStories");
  }

  function userStoryReference(storyId) {
    return doc(userStoryCollection(), storyId);
  }

  function onProjectChange(event) {
    appState.activeProjectId = event.target.value;
    appState.selectedTaskIds.clear();
    persistPreferences();
    updateMembersControl();
    loadPlanningRecords();
    loadSprints();
    loadData();
  }

  function updateMembersControl() {
    const active = appState.projects.find((project) => project.id === appState.activeProjectId);
    els.membersBtn.classList.toggle("is-hidden", !active || active.role !== "owner");
    els.editProjectBtn.classList.toggle("is-hidden", !active || active.role !== "owner");
    els.archiveProjectBtn.classList.toggle("is-hidden", !active || active.role !== "owner");
    els.adminUsersBtn.classList.toggle("is-hidden", !appState.isAdmin);
    renderProfile();
  }

  function normalizeRecords(records) {
    return records.map((record, index) => {
      const cleaned = trimObjectKeys(record);
      const statusRaw = getString(cleaned.status || cleaned.Status);
      const statusKey = normalizeStatus(statusRaw);
      const priorityRaw = getString(cleaned.priority || cleaned.Priority || cleaned.Severity || cleaned.Rank);
      const priority = normalizePriority(priorityRaw);
      const priorityText = priority === "none" ? "No Priority" : priority.charAt(0).toUpperCase() + priority.slice(1);

      const startDate = parseDate(cleaned.startDate || cleaned["Start Date"]);
      const endDate = parseDate(cleaned.endDate || cleaned["End Date"]);
      const sprintStartDate = parseDate(cleaned.sprintStartDate || cleaned["Sprint Start Date"]);
      const sprintEndDate = parseDate(cleaned.sprintEndDate || cleaned["Sprint End Date"]);
      const dueDate = endDate || sprintEndDate;

      const pi = appState.programIncrements.find((item) => item.id === getString(cleaned.piId || cleaned.PI_ID))?.name
        || getString(cleaned.pi || cleaned.PI) || getString(cleaned.piId || cleaned.PI_ID) || "Unspecified PI";
      const sprint = getString(cleaned.sprint || cleaned.Sprint) || "Unspecified Sprint";
      const taskTitle = getString(cleaned.task || cleaned.Task) || getString(cleaned.userStory || cleaned["User Story"]) || `Task ${index + 1}`;

      return {
        id: getString(cleaned.id) || `task-${index + 1}`,
        code: getString(cleaned.code),
        originalIndex: index,
        raw: cleaned,
        archived: cleaned.archived === true,
        pi,
        sprint,
        sprintKey: `${pi}::${sprint}`,
        feature: appState.features.find((item) => item.id === getString(cleaned.featureId || cleaned.Feature_ID))?.name
          || getString(cleaned.feature || cleaned.Feature) || "Unspecified Feature",
        featureId: getString(cleaned.featureId || cleaned.Feature_ID) || "-",
        story: getString(cleaned.userStory || cleaned["User Story"]) || "-",
        storyId: getString(cleaned.storyId || cleaned.Story_ID) || "-",
        task: taskTitle,
        assignee: getString(cleaned.assignee || cleaned.Assignee) || "Unassigned",
        description: getString(cleaned.description || cleaned.Description) || "No description",
        subtasks: Array.isArray(cleaned.subtasks) ? cleaned.subtasks : [],
        dependencies: Array.isArray(cleaned.dependencies) ? cleaned.dependencies : [],
        app: getString(cleaned.app || cleaned.App) || "-",
        storyPoints: cleaned.storyPoints ?? cleaned["Story Points"] ?? "-",
        sprintStartDate,
        sprintEndDate,
        statusRaw,
        statusKey,
        statusLabel: statusDisplay(statusKey),
        priority,
        priorityText,
        startDate,
        dueDate,
        overdue: Boolean(dueDate && isPast(dueDate) && statusKey !== "done"),
        capacity: cleaned.capacity ?? cleaned.Capacity ?? "-"
      };
    });
  }

  function trimObjectKeys(record) {
    const out = {};
    Object.keys(record).forEach((key) => {
      const safeKey = String(key).trim();
      const value = record[key];
      out[safeKey] = typeof value === "string" ? value.trim() : value;
    });
    return out;
  }

  function getString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function normalizeStatus(value) {
    const status = (value || "").toLowerCase().replace(/\s+/g, "");
    if (["done", "completed", "closed"].includes(status)) return "done";
    if (["inprogress", "active", "ongoing", "working"].includes(status)) return "inprogress";
    return "todo";
  }

  function statusDisplay(statusKey) {
    if (statusKey === "done") return "Done";
    if (statusKey === "inprogress") return "In Progress";
    return "To Do";
  }

  function normalizePriority(value) {
    const normalized = (value || "").toLowerCase();
    if (normalized.includes("high") || normalized === "p0" || normalized === "p1") return "high";
    if (normalized.includes("medium") || normalized === "p2") return "medium";
    if (normalized.includes("low") || normalized === "p3" || normalized === "p4") return "low";
    return "none";
  }

  function parseDate(value) {
    const text = getString(value);
    if (!text) return null;
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function getDateRange(startDate, endDate) {
    if (!(startDate instanceof Date) || !(endDate instanceof Date)) return [];
    const start = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
    const end = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return [];
    const dates = [];
    for (const date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) dates.push(new Date(date));
    return dates;
  }

  function isPast(date) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const compare = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    return compare < today;
  }

  function pointsOf(task) {
    const parsed = Number(task.storyPoints);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function groupByHierarchy(tasks) {
    return tasks.reduce((acc, task) => {
      if (!acc[task.pi]) acc[task.pi] = {};
      if (!acc[task.pi][task.feature]) acc[task.pi][task.feature] = {};
      if (!acc[task.pi][task.feature][task.story]) acc[task.pi][task.feature][task.story] = [];
      acc[task.pi][task.feature][task.story].push(task);
      return acc;
    }, {});
  }

  async function populateFilters(tasks) {
    populatePlanningFilterOptions();
    fillSelect(els.sprintFilter, collectUnique(tasks, "sprint"), "All Sprints");
    fillSelect(els.statusFilter, ["todo", "inprogress", "done"], "All statuses");
    const selectedStatus = appState.filters.status;
    els.statusFilter.value = ["todo", "inprogress", "done"].includes(selectedStatus) ? selectedStatus : "all";
    appState.filters.status = els.statusFilter.value;
    const selectedAssignee = appState.filters.assignee;
    try {
      const memberResult = await fetchAssignableMembers();
      // Normalize the directory response defensively: older callers/data may return
      // a keyed object rather than an array. A directory issue must not break filters.
      const members = Array.isArray(memberResult)
        ? memberResult
        : Object.values(memberResult || {}).filter((member) => member && typeof member === "object");
      const names = [...new Set([
        "Unassigned",
        ...members.map((member) => String(member.displayName || member.name || "").trim()).filter(Boolean),
        ...tasks.map((task) => String(task.assignee || "").trim()).filter(Boolean)
      ])].sort((a, b) => a.localeCompare(b));
      fillSelect(els.assigneeFilter, names, "All Assignees");
      els.assigneeFilter.value = names.includes(selectedAssignee) ? selectedAssignee : "all";
      appState.filters.assignee = els.assigneeFilter.value;
    } catch (error) {
      console.error("Could not load assignee filter options", error);
      // Fail visibly and safely back to task-backed options rather than leaving
      // an empty selector or breaking the rest of the board.
      const taskAssignees = collectUnique(tasks, "assignee").filter(Boolean);
      fillSelect(els.assigneeFilter, taskAssignees, "All Assignees");
      els.assigneeFilter.value = taskAssignees.includes(selectedAssignee) ? selectedAssignee : "all";
      appState.filters.assignee = els.assigneeFilter.value;
    }
  }

  function collectUnique(tasks, key) {
    return [...new Set(tasks.map((item) => item[key]))].sort((a, b) => a.localeCompare(b));
  }

  function fillSelect(select, options, allLabel) {
    select.innerHTML = "";
    const allOption = document.createElement("option");
    allOption.value = "all";
    allOption.textContent = allLabel;
    select.appendChild(allOption);
    options.forEach((value) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });
  }

  function monthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  }

  function populateCalendarMonthOptions() {
    if (!els.calendarMonth) return;
    const now = new Date();
    const monthMap = new Map();
    const addMonth = (date) => {
      const first = new Date(date.getFullYear(), date.getMonth(), 1);
      monthMap.set(monthKey(first), first);
    };

    // Always allow navigation around the current month, even when no sprint has dates.
    for (let offset = -6; offset <= 12; offset += 1) {
      addMonth(new Date(now.getFullYear(), now.getMonth() + offset, 1));
    }

    // Include every month spanned by a sprint, not just its start and end months.
    appState.sprintCatalog.forEach((sprint) => {
      if (!sprint.startDate || !sprint.endDate) return;
      const start = new Date(sprint.startDate.getFullYear(), sprint.startDate.getMonth(), 1);
      const end = new Date(sprint.endDate.getFullYear(), sprint.endDate.getMonth(), 1);
      if (end < start) return;
      for (let cursor = new Date(start); cursor <= end; cursor.setMonth(cursor.getMonth() + 1)) addMonth(cursor);
    });

    const selected = appState.calendarMonth || monthKey(now);
    const sorted = [...monthMap.entries()].sort((a, b) => a[1] - b[1]);
    els.calendarMonth.replaceChildren();
    sorted.forEach(([key, date]) => {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = date.toLocaleString(undefined, { month: "long", year: "numeric" });
      els.calendarMonth.appendChild(option);
    });

    appState.calendarMonth = monthMap.has(selected) ? selected : monthKey(now);
    els.calendarMonth.value = appState.calendarMonth;
  }

  function resetFilters() {
    appState.filters.pi = "all";
    appState.filters.sprint = "all";
    appState.filters.feature = "all";
    appState.filters.assignee = "all";
    appState.filters.status = "all";
    appState.filters.priority = "all";
    appState.filters.quick = new Set();
    appState.filters.search = "";
    if (els.piFilter) els.piFilter.value = "all";
    if (els.sprintFilter) els.sprintFilter.value = "all";
    if (els.featureFilter) els.featureFilter.value = "all";
    if (els.assigneeFilter) els.assigneeFilter.value = "all";
    if (els.statusFilter) els.statusFilter.value = "all";
    const priorityFilterEl = document.getElementById("priorityFilter");
    if (priorityFilterEl) priorityFilterEl.value = "all";
    document.querySelectorAll(".quick-chip").forEach((chip) => {
      chip.classList.remove("is-active");
      chip.setAttribute("aria-pressed", "false");
    });
    if (els.searchInput) els.searchInput.value = "";
    const advancedFilters = document.querySelector(".advanced-filter-details");
    if (advancedFilters) advancedFilters.open = false;
    persistPreferences();
    applyFiltersAndRender();
  }

  function onFilterChange() {
    appState.filters.pi = els.piFilter.value;
    appState.filters.sprint = els.sprintFilter.value;
    appState.filters.feature = els.featureFilter.value;
    appState.filters.assignee = els.assigneeFilter.value;
    appState.filters.status = els.statusFilter.value;
    persistPreferences();
    applyFiltersAndRender();
  }

  function onSearchInput(event) {
    appState.filters.search = event.target.value.trim().toLowerCase();
    persistPreferences();
    applyFiltersAndRender();
  }

  function onSortChange(event) {
    appState.sortBy = event.target.value;
    persistPreferences();
    applyFiltersAndRender();
  }

  function onListSort(key) {
    const nextDirection = appState.listSort.key === key && appState.listSort.direction === "asc" ? "desc" : "asc";
    appState.listSort = { key, direction: nextDirection };
    appState.listPage = 1;
    renderList(appState.filteredTasks);
  }

  function changeListPage(page) {
    const totalPages = Math.max(1, Math.ceil(appState.filteredTasks.length / appState.listPageSize));
    appState.listPage = Math.min(totalPages, Math.max(1, page));
    renderList(appState.filteredTasks);
  }

  function renderListPagination(totalItems) {
    if (!els.listPagination) return;
    const totalPages = Math.max(1, Math.ceil(totalItems / appState.listPageSize));
    appState.listPage = Math.min(totalPages, Math.max(1, appState.listPage));
    const start = totalItems ? (appState.listPage - 1) * appState.listPageSize + 1 : 0;
    const end = Math.min(totalItems, appState.listPage * appState.listPageSize);
    const pageButtons = [];
    const addPage = (page) => pageButtons.push(
      `<button type="button" class="list-page-number${page === appState.listPage ? " is-active" : ""}" data-list-page="${page}" aria-label="Go to page ${page}" aria-current="${page === appState.listPage ? "page" : "false"}">${page}</button>`
    );
    const first = Math.max(1, Math.min(appState.listPage - 2, totalPages - 4));
    const last = Math.min(totalPages, first + 4);
    if (first > 1) {
      addPage(1);
      if (first > 2) pageButtons.push('<span class="list-page-ellipsis" aria-hidden="true">…</span>');
    }
    for (let page = first; page <= last; page += 1) addPage(page);
    if (last < totalPages) {
      if (last < totalPages - 1) pageButtons.push('<span class="list-page-ellipsis" aria-hidden="true">…</span>');
      addPage(totalPages);
    }
    els.listPagination.innerHTML = `
      <div class="list-pagination-info" aria-live="polite">
        <span>Showing <strong>${start}–${end}</strong> of <strong>${totalItems}</strong> tasks</span>
        <label for="listPageSize">Rows per page
          <select id="listPageSize" class="list-page-size" aria-label="Rows per page">
            ${[10, 25, 50].map(size => `<option value="${size}" ${appState.listPageSize === size ? "selected" : ""}>${size}</option>`).join("")}
          </select>
        </label>
      </div>
      <nav class="list-pagination-controls" aria-label="Work item pages">
        <button type="button" class="list-page-nav" data-list-page="${appState.listPage - 1}" ${appState.listPage <= 1 ? "disabled" : ""} aria-label="Previous page">‹ <span>Previous</span></button>
        <div class="list-page-numbers">${pageButtons.join("")}</div>
        <button type="button" class="list-page-nav" data-list-page="${appState.listPage + 1}" ${appState.listPage >= totalPages ? "disabled" : ""} aria-label="Next page"><span>Next</span> ›</button>
      </nav>`;
    els.listPagination.querySelectorAll("[data-list-page]").forEach(button => {
      button.addEventListener("click", () => changeListPage(Number(button.dataset.listPage)));
    });
    els.listPagination.querySelector("#listPageSize")?.addEventListener("change", event => {
      appState.listPageSize = Number(event.target.value) || 10;
      appState.listPage = 1;
      renderList(appState.filteredTasks);
    });
  }

  function onWipLimitChange() {
    appState.wipLimits.todo = parseLimitValue(els.todoLimit.value);
    appState.wipLimits.inprogress = parseLimitValue(els.inprogressLimit.value);
    appState.wipLimits.done = parseLimitValue(els.doneLimit.value);
    persistPreferences();
    applyFiltersAndRender();
  }

  function onCalendarMonthChange(event) {
    appState.calendarMonth = event.target.value;
    persistPreferences();
    renderSprintLegend();
    renderSprintCalendar();
  }

  function parseLimitValue(value) {
    if (!value) return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return Math.floor(parsed);
  }

  function renderActiveFilterPills() {
    const container = document.getElementById("activeFilterPills");
    if (!container) return;
    const pills = [];
    if (appState.filters.pi !== "all") pills.push({ key: "pi", label: `PI: ${appState.filters.pi}` });
    if (appState.filters.sprint !== "all") pills.push({ key: "sprint", label: `Sprint: ${appState.filters.sprint}` });
    if (appState.filters.feature !== "all") pills.push({ key: "feature", label: `Feature: ${appState.filters.feature}` });
    if (appState.filters.assignee !== "all") pills.push({ key: "assignee", label: `Assignee: ${appState.filters.assignee}` });
    if (appState.filters.status !== "all") pills.push({ key: "status", label: `Status: ${appState.filters.status}` });
    if (appState.filters.priority !== "all") pills.push({ key: "priority", label: `Priority: ${appState.filters.priority}` });
    if (appState.filters.search) pills.push({ key: "search", label: `Search: "${appState.filters.search}"` });
    const quickLabels = { mine: "My Tasks", overdue: "Overdue", unassigned: "Unassigned", high: "High Priority", active: "Active Only" };
    appState.filters.quick.forEach((q) => pills.push({ key: `quick:${q}`, label: quickLabels[q] || q }));
    if (!pills.length) {
      container.innerHTML = "";
      return;
    }
    container.innerHTML = pills.map((pill) =>
      `<button type="button" class="active-filter-pill" data-clear-filter="${escapeHtml(pill.key)}" aria-label="Remove ${escapeHtml(pill.label)}">${escapeHtml(pill.label)} <span aria-hidden="true">×</span></button>`
    ).join("") + '<button type="button" class="active-filter-clear" data-clear-filter="all">Clear all</button>';
    container.querySelectorAll("[data-clear-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.clearFilter;
        if (key === "all") { resetFilters(); return; }
        if (key.startsWith("quick:")) {
          const q = key.slice(6);
          appState.filters.quick.delete(q);
          const chip = document.querySelector(`.quick-chip[data-quick-filter="${q}"]`);
          if (chip) { chip.classList.remove("is-active"); chip.setAttribute("aria-pressed", "false"); }
        } else if (key === "priority") {
          appState.filters.priority = "all";
          const sel = document.getElementById("priorityFilter");
          if (sel) sel.value = "all";
        } else if (key === "search") {
          appState.filters.search = "";
          if (els.searchInput) els.searchInput.value = "";
        } else {
          appState.filters[key] = "all";
          const elMap = { pi: els.piFilter, sprint: els.sprintFilter, feature: els.featureFilter, assignee: els.assigneeFilter, status: els.statusFilter };
          if (elMap[key]) elMap[key].value = "all";
        }
        persistPreferences();
        applyFiltersAndRender();
      });
    });
  }

  function applyFiltersAndRender() {
    const myUid = appState.user?.uid || "";
    const myName = String(appState.user?.displayName || "").trim().toLowerCase();
    appState.filteredTasks = appState.allTasks.filter((task) => {
      const matchesPi = appState.filters.pi === "all" || task.pi === appState.filters.pi;
      const matchesSprint = appState.filters.sprint === "all" || task.sprint === appState.filters.sprint;
      const matchesFeature = appState.filters.feature === "all" || task.feature === appState.filters.feature;
      const matchesAssignee = appState.filters.assignee === "all" || task.assignee === appState.filters.assignee;
      const matchesStatus = appState.filters.status === "all" || task.statusKey === appState.filters.status;
      const matchesPriority = appState.filters.priority === "all" || task.priority === appState.filters.priority;
      const matchesSearch = matchesTaskSearch(task, appState.filters.search);
      if (!(matchesPi && matchesSprint && matchesFeature && matchesAssignee && matchesStatus && matchesSearch && matchesPriority)) return false;
      for (const q of appState.filters.quick) {
        if (q === "mine") {
          const isMine = (myUid && task.raw?.assigneeUid === myUid) || (myName && String(task.assignee || "").trim().toLowerCase() === myName);
          if (!isMine) return false;
        }
        if (q === "overdue" && !task.overdue) return false;
        if (q === "unassigned" && task.assignee && task.assignee !== "Unassigned") return false;
        if (q === "high" && task.priority !== "high") return false;
        if (q === "active" && task.statusKey === "done") return false;
      }
      return true;
    });

    renderActiveFilterPills();
    appState.listPage = 1;
    renderDashboard(appState.filteredTasks);
    renderBoard(appState.filteredTasks);
    renderList(appState.filteredTasks);
    renderUserStories(appState.filteredTasks);
    populateUserStoryOptions(appState.allTasks);
    updateStats(appState.filteredTasks);
    renderInsights();
  }

  function renderDashboard(tasks) {
    if (!els.dashboardTasks) return;
    const ordered = sortTasks(tasks, appState.sortBy).slice(0, 6);
    renderDashboardCharts();
    renderDashboardUpdates();
    els.dashboardTasks.innerHTML = "";
    if (!ordered.length) {
      const noTasksInProject = appState.allTasks.length === 0;
      els.dashboardTasks.innerHTML = noTasksInProject
        ? '<div class="dashboard-empty"><strong>No tasks in this project yet</strong><span>Create your first task or user story to start tracking delivery.</span>' + (planningCanEdit() ? '<button type="button" class="secondary-action dashboard-empty-cta" data-empty-create-task>+ Create first task</button>' : '') + '</div>'
        : '<div class="dashboard-empty"><strong>No tasks match these filters</strong><span>Adjust the filters in the sidebar or create a task.</span></div>';
      els.dashboardTasks.querySelector("[data-empty-create-task]")?.addEventListener("click", () => openTaskEditor(null));
      return;
    }
    ordered.forEach((task, index) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "dashboard-task-row status-" + escapeHtml(task.statusKey);
      item.innerHTML = '<span class="dashboard-task-sequence" aria-hidden="true">' + String(index + 1).padStart(2, "0") + '</span><span class="dashboard-task-main"><strong>' + escapeHtml(task.task) + '</strong><small>' + escapeHtml(task.feature) + ' <i aria-hidden="true">·</i> ' + escapeHtml(task.assignee || "Unassigned") + '</small></span><span class="dashboard-task-status">' + escapeHtml(task.statusLabel || "To Do") + '</span><span class="dashboard-task-open" aria-hidden="true">→</span>';
      item.addEventListener("click", () => openTaskModal(task));
      els.dashboardTasks.appendChild(item);
    });
  }

  function renderDashboardUpdates(errorMessage = "") {
    if (!els.dashboardUpdates) return;
    const updates = [...appState.taskUpdates].sort((a, b) => updateTimestamp(b.createdAt) - updateTimestamp(a.createdAt)).slice(0, 20);
    if (errorMessage || !updates.length) {
      els.dashboardUpdates.innerHTML = '<div class="dashboard-updates-empty"><strong>' + escapeHtml(errorMessage || "No task updates yet") + '</strong><span>Open a task and add the first daily update or discussion note.</span></div>';
      return;
    }
    els.dashboardUpdates.innerHTML = updates.map((update) => '<button type="button" class="dashboard-update-row" data-update-task-id="' + escapeHtml(update.taskId) + '"><span class="dashboard-update-avatar">' + escapeHtml(initialsFor(update.authorName || "User")) + '</span><span class="dashboard-update-content"><span class="dashboard-update-heading"><strong>' + escapeHtml(update.taskName || "Task") + '</strong><time>' + escapeHtml(formatUpdateTime(update.createdAt)) + '</time></span><span class="dashboard-update-summary"><b>' + escapeHtml(update.authorName || "Unknown user") + '</b><span aria-hidden="true">·</span><em>' + escapeHtml(update.body || "") + '</em></span></span><span class="dashboard-task-open" aria-hidden="true">→</span></button>').join("");
  }

  function updateTimestamp(value) {
    if (value?.toDate) return value.toDate().getTime();
    if (value instanceof Date) return value.getTime();
    const parsed = new Date(value || 0).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function formatUpdateTime(value) {
    const timestamp = updateTimestamp(value);
    return timestamp ? new Date(timestamp).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "Saving…";
  }

  function initialsFor(value) {
    return String(value || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "U";
  }

  function renderDashboardCharts() {
    if (typeof window.Chart === "undefined") return;
    const activeSprint = getActiveSprintMeta();
    const sprintTasks = activeSprint ? activeSprint.tasks : [];

    if (els.dashboardBurndownChart) {
      if (appState.charts.dashboardBurndown) appState.charts.dashboardBurndown.destroy();
      const canvas = els.dashboardBurndownChart;
      if (!activeSprint || !activeSprint.startDate || !activeSprint.endDate) {
        if (els.dashboardBurndownSubtitle) els.dashboardBurndownSubtitle.textContent = "No sprint date range available";
        appState.charts.dashboardBurndown = new window.Chart(canvas, {
          type: "line", data: { labels: [], datasets: [] },
          options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
        });
      } else {
        const dates = getDateRange(activeSprint.startDate, activeSprint.endDate);
        const labels = dates.map((date) => `${date.getDate()}/${date.getMonth() + 1}`);
        const total = sprintTasks.reduce((sum, task) => sum + pointsOf(task), 0);
        const completed = sprintTasks.filter((task) => task.statusKey === "done").reduce((sum, task) => sum + pointsOf(task), 0);
        const ideal = labels.map((_, index) => labels.length === 1 ? 0 : Number((total - (total * index) / (labels.length - 1)).toFixed(2)));
        const remaining = Math.max(total - completed, 0);
        const sprintRecord = appState.sprints.find((s) => s.name === activeSprint.sprint);
        if (sprintRecord?.id) loadSprintSnapshots(sprintRecord.id);
        const snapshots = sprintRecord?.id ? (appState.sprintSnapshots?.[sprintRecord.id] || []) : [];
        const snapshotByDate = new Map(snapshots.map((item) => [String(item.date || ""), Math.max(0, Number(item.remainingPoints) || 0)]));
        const now = new Date();
        const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const hasHistory = snapshots.length > 0;
        const actualSeries = hasHistory
          ? dates.map((date) => {
              const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
              if (snapshotByDate.has(iso)) return snapshotByDate.get(iso);
              if (iso === todayIso) return remaining;
              return null;
            })
          : labels.map(() => remaining);
        if (els.dashboardBurndownSubtitle) els.dashboardBurndownSubtitle.textContent = `${activeSprint.sprint} · ${formatDate(activeSprint.startDate)} – ${formatDate(activeSprint.endDate)}`;
        appState.charts.dashboardBurndown = new window.Chart(canvas, {
          type: "line",
          data: { labels, datasets: [
            { label: "Ideal Remaining", data: ideal, borderColor: "#8aa2bf", borderDash: [6, 4], tension: 0.2 },
            { label: hasHistory ? "Actual Remaining" : "Current Remaining (snapshot)", data: actualSeries, borderColor: "#0f5bd8", backgroundColor: "rgba(15, 91, 216, 0.08)", fill: false, spanGaps: true, tension: 0.15 }
          ]},
          options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, title: { display: true, text: "Story Points" } } } }
        });
      }
    }

    if (els.dashboardVelocityChart) {
      if (appState.charts.dashboardVelocity) appState.charts.dashboardVelocity.destroy();
      let eligible = [...appState.sprintCatalog];
      if (appState.filters.pi !== "all") eligible = eligible.filter((sprint) => sprint.pi === appState.filters.pi);
      const sprints = eligible.slice(-8);
      const labels = sprints.map((sprint) => `${sprint.pi} · ${sprint.sprint}`);
      const committed = sprints.map((sprint) => sprint.tasks.reduce((sum, task) => sum + pointsOf(task), 0));
      const done = sprints.map((sprint) => sprint.tasks.filter((task) => task.statusKey === "done").reduce((sum, task) => sum + pointsOf(task), 0));
      appState.charts.dashboardVelocity = new window.Chart(els.dashboardVelocityChart, {
        type: "bar",
        data: { labels, datasets: [
          { label: "Committed", data: committed, backgroundColor: "#b8d4fb" },
          { label: "Completed", data: done, backgroundColor: "#2c78df" }
        ]},
        options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, title: { display: true, text: "Story Points" } } }, plugins: { legend: { position: "bottom" } } }
      });
    }
  }

  function matchesTaskSearch(task, searchValue) {
    if (!searchValue) return true;
    const searchable = [
      task.task,
      task.story,
      task.storyId,
      task.feature,
      task.assignee,
      task.pi,
      task.sprint,
      task.statusLabel,
      task.description
    ]
      .join(" ")
      .toLowerCase();
    return searchable.includes(searchValue);
  }

  function populateUserStoryOptions(tasks) {
    if (!els.taskUserStoryInput) return;
    const selected = els.taskUserStoryInput.value;
    const stories = new Map();
    appState.userStories.forEach((story) => {
      const title = String(story.title || "").trim();
      if (title) stories.set(story.id, { value: story.id, title });
    });
    tasks.forEach((task) => {
      const title = String(task.raw.userStory || task.story || "").trim();
      if (!title || title === "-") return;
      const id = String(task.raw.userStoryId || "").trim();
      const value = id || `legacy:${title}`;
      if (!stories.has(value)) stories.set(value, { value, title });
    });
    els.taskUserStoryInput.innerHTML = '<option value="">Standalone task — no User Story</option>' +
      [...stories.values()].sort((a, b) => a.title.localeCompare(b.title))
        .map((story) => `<option value="${escapeHtml(story.value)}" data-title="${escapeHtml(story.title)}">${escapeHtml(story.title)}</option>`).join("");
    if (selected && [...els.taskUserStoryInput.options].some((option) => option.value === selected)) {
      els.taskUserStoryInput.value = selected;
    }
  }

  function renderUserStories(tasks) {
    const groups = new Map();
    appState.userStories.forEach((record) => {
      const title = String(record.title || "").trim();
      if (!title) return;
      groups.set(`id:${record.id}`, {
        id: record.id, code: String(record.code || ""), title, description: String(record.description || ""),
        acceptanceCriteria: Array.isArray(record.acceptanceCriteria) ? record.acceptanceCriteria : [],
        lifecycle: record.lifecycle || "Draft",
        owner: String(record.owner || ""),
        ownerUid: String(record.ownerUid || ""),
        pi: record.pi || "", piId: record.piId || "",
        feature: record.feature || "", featureId: record.featureId || "",
        startDate: record.startDate || "", endDate: record.endDate || "",
        archived: record.archived === true, tasks: []
      });
    });
    tasks.forEach((task) => {
      const title = String(task.raw.userStory || task.story || "").trim();
      if (!title || title === "-") return;
      const stableId = String(task.raw.userStoryId || "").trim();
      const key = stableId ? `id:${stableId}` : `legacy:${title.toLocaleLowerCase()}`;
      if (!groups.has(key)) groups.set(key, {
        id: stableId, title, description: "", acceptanceCriteria: [],
        lifecycle: "Draft", pi: "", feature: "", startDate: "", endDate: "", archived: false, tasks: []
      });
      const group = groups.get(key);
      group.tasks.push(task);
      if (!group.description) group.description = String(task.raw.userStoryDescription || "").trim();
      if (!group.pi) group.pi = task.raw.pi || "";
      if (!group.feature) group.feature = task.raw.feature || "";
      if (group.lifecycle === "Draft" && task.raw.userStoryStatus) group.lifecycle = task.raw.userStoryStatus;
    });
    const allStories = [...groups.values()];
    const storySearch = appState.filters.search;
    const stories = allStories.filter((story) => {
      if (appState.showArchivedStories ? !story.archived : story.archived) return false;
      if (appState.filters.pi !== "all" && String(story.pi || "") !== appState.filters.pi) return false;
      if (appState.filters.feature !== "all" && String(story.feature || "") !== appState.filters.feature) return false;
      if (appState.filters.sprint !== "all" && !story.tasks.some((task) => task.sprint === appState.filters.sprint)) return false;
      if (appState.filters.assignee !== "all" && !story.tasks.some((task) => task.assignee === appState.filters.assignee)) return false;
      if (storySearch) {
        const storyText = [story.title, story.description, ...(story.acceptanceCriteria || [])].join(" ").toLowerCase();
        if (!storyText.includes(storySearch) && story.tasks.length === 0) return false;
        if (!storyText.includes(storySearch) && story.tasks.length > 0 && !story.tasks.some((task) => matchesTaskSearch(task, storySearch))) return false;
      }
      return true;
    }).sort((a,b) => a.title.localeCompare(b.title));
    els.storiesSummary.textContent = `${stories.length} ${appState.showArchivedStories ? "archived" : "active"} stor${stories.length === 1 ? "y" : "ies"} · ${stories.reduce((n,s) => n+s.tasks.length,0)} linked tasks`;
    if (!stories.length) {
      els.storiesGrid.innerHTML = '<div class="stories-empty"><strong>No user stories yet</strong><p>Create your first story. You can add tasks whenever you are ready.</p><button class="save-task-btn" type="button" data-create-story>+ Create User Story</button></div>';
      els.storiesGrid.querySelector("[data-create-story]")?.addEventListener("click", () => openStoryEditor());
      return;
    }
    els.storiesGrid.innerHTML = stories.map((story) => {
      const counts = { todo: 0, inprogress: 0, done: 0 };
      story.tasks.forEach((task) => counts[task.statusKey] = (counts[task.statusKey] || 0) + 1);
      const storyPoints = story.tasks.reduce((total, task) => total + (Number(task.storyPoints) || 0), 0);
      const criteria = story.acceptanceCriteria.length ? `<p class="story-criteria-count">${story.acceptanceCriteria.length} acceptance criteria</p>` : "";
      const doneCount = counts.done;
      const completion = story.tasks.length ? Math.round(doneCount / story.tasks.length * 100) : 0;
      const detailsOpen = appState.expandedStoryTaskIds.has(story.id);
      const resolvedFeature = appState.features.find((item) => item.id === story.featureId || item.name === story.feature);
      const resolvedPI = appState.programIncrements.find((item) => item.id === story.piId || item.name === story.pi);
      const resolvedOwner = story.owner || appState.memberDirectory.find((member) => member.uid === story.ownerUid)?.displayName || (story.ownerUid ? "Assigned member" : "Unassigned");
      const featureLabel = resolvedFeature ? (resolvedFeature.code ? `${resolvedFeature.code} · ${resolvedFeature.name}` : resolvedFeature.name) : (story.feature || "Unlinked");
      const piLabel = resolvedPI ? (resolvedPI.code ? `${resolvedPI.code} · ${resolvedPI.name}` : resolvedPI.name) : (story.pi || "Unlinked");
      return `<article class="story-card story-row${story.archived ? " is-archived" : ""}${detailsOpen ? " is-expanded" : ""}">
        <div class="story-row-main">
          <div class="story-row-title"><span class="story-card-label">${story.archived ? "ARCHIVED" : "USER STORY"}</span><h3>${escapeHtml(story.title)}</h3><p class="story-description">${escapeHtml(story.description || "No description added yet.")}</p><div class="entity-id-line"><span>STORY ID</span><code>${escapeHtml(story.code || "Legacy / not assigned")}</code></div></div>
          <div class="story-row-status"><span class="story-lifecycle-pill">${escapeHtml(story.lifecycle)}</span><span class="story-task-count">${story.tasks.length} task${story.tasks.length===1?"":"s"}</span></div>
          <div class="story-row-progress"><div class="story-progress-copy"><span>Task progress</span><strong>${completion}%</strong></div><div class="story-progress-track"><span style="width:${completion}%"></span></div><small>${counts.done} of ${story.tasks.length} done</small></div>
          <div class="story-row-points"><small>Points</small><strong>${storyPoints}</strong></div>
          <button type="button" class="story-details-toggle${detailsOpen ? " is-active" : ""}" data-toggle-story-details="${escapeHtml(story.id)}" aria-expanded="${detailsOpen}">${detailsOpen ? "Hide details ↑" : "View details ↓"}</button>
        </div>
        <div class="story-row-actions"><button type="button" class="story-edit" data-edit-story-id="${escapeHtml(story.id)}">Edit</button>${story.archived ? "" : `<button type="button" class="story-add-task" data-story-title="${escapeHtml(story.title)}" data-story-id="${escapeHtml(story.id)}" data-story-description="${escapeHtml(story.description)}">+ Add task</button>`}<button type="button" class="story-archive-action" data-archive-story-id="${escapeHtml(story.id)}" data-archive-story-title="${escapeHtml(story.title)}">${story.archived ? "Restore" : "Archive"}</button></div>
        <div class="story-row-details" ${detailsOpen ? "" : "hidden"}>
          <div class="story-detail-heading"><div><span class="story-card-label">STORY DETAILS</span><h4>${escapeHtml(story.title)}</h4><p>Review the story definition and track delivery without leaving this list.</p></div><span class="story-detail-completion">${completion}% complete</span></div>
          <div class="story-detail-layout">
            <div class="story-detail-column">
              <section class="story-detail-panel"><div class="story-detail-panel-title"><span class="story-detail-icon">◎</span><div><h5>Overview</h5><p>Lifecycle and delivery summary</p></div></div>
                <div class="story-detail-stats"><div><small>Lifecycle</small><strong>${escapeHtml(story.lifecycle)}</strong></div><div><small>Owner</small><strong>${escapeHtml(resolvedOwner)}</strong></div><div><small>Feature</small><strong>${escapeHtml(featureLabel)}</strong></div><div><small>Program Increment</small><strong>${escapeHtml(piLabel)}</strong></div><div><small>Total tasks</small><strong>${story.tasks.length}</strong></div><div><small>Completed</small><strong>${counts.done} / ${story.tasks.length}</strong></div><div><small>Story points</small><strong>${escapeHtml(formatPointsLabel(storyPoints))}</strong></div></div>
                <div class="story-detail-status-line"><span class="story-status-dot todo"></span>To do <strong>${counts.todo}</strong><span class="story-status-dot progress"></span>In progress <strong>${counts.inprogress}</strong><span class="story-status-dot done"></span>Done <strong>${counts.done}</strong></div>
              </section>
              <section class="story-detail-panel"><div class="story-detail-panel-title"><span class="story-detail-icon">✓</span><div><h5>Acceptance criteria</h5><p>Conditions for considering this story complete</p></div><span class="story-detail-count">${story.acceptanceCriteria.length}</span></div>
                ${story.acceptanceCriteria.length ? `<ul class="story-criteria-list">${story.acceptanceCriteria.map(item => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : '<div class="story-detail-empty-box"><strong>No acceptance criteria yet</strong><p>Add clear, testable outcomes when editing this story.</p><button type="button" class="story-inline-edit" data-edit-story-id="${escapeHtml(story.id)}">Edit story</button></div>'}
              </section>
            </div>
            <section class="story-detail-panel story-linked-panel"><div class="story-detail-panel-title"><span class="story-detail-icon">☷</span><div><h5>Linked tasks</h5><p>Tasks contributing to this story's progress</p></div><span class="story-detail-count">${story.tasks.length}</span><button type="button" class="story-add-task story-detail-add" data-story-title="${escapeHtml(story.title)}" data-story-id="${escapeHtml(story.id)}" data-story-description="${escapeHtml(story.description)}" ${story.archived ? "disabled" : ""}>+ Add task</button></div>
              ${story.tasks.length ? `<div class="story-linked-task-list">${story.tasks.map((task,index) => `<button type="button" class="story-linked-task" data-story-task="${escapeHtml(task.id)}"><span class="story-task-index">${index+1}</span><span class="story-linked-task-name">${escapeHtml(task.task)}<small>${escapeHtml(task.code || "Legacy")} · ${escapeHtml(formatPointsLabel(task.storyPoints))}</small></span><span class="story-linked-status status-${escapeHtml(String(task.statusKey||"todo").toLowerCase())}">${escapeHtml(task.statusLabel)}</span><span class="story-linked-assignee" title="Task owner"><span class="story-assignee-avatar">${escapeHtml((task.assignee && task.assignee !== "Unassigned" ? task.assignee : "U").split(/\\s+/).map(part => part[0]).join("").slice(0,2).toUpperCase())}</span><span>${escapeHtml(task.assignee || "Unassigned")}</span></span><span class="story-linked-open" aria-hidden="true">›</span></button>`).join("")}</div>` : '<div class="story-detail-empty-box"><strong>No linked tasks</strong><p>Break this story into tasks to start tracking delivery.</p></div>'}
            </section>
          </div>
        </div></article>`;
    }).join("");
    els.storiesGrid.querySelectorAll("[data-toggle-story-details]").forEach(button => button.addEventListener("click", () => {
      const id = button.dataset.toggleStoryDetails;
      if (appState.expandedStoryTaskIds.has(id)) appState.expandedStoryTaskIds.delete(id);
      else appState.expandedStoryTaskIds.add(id);
      renderUserStories(appState.filteredTasks);
    }));
    els.storiesGrid.querySelectorAll("[data-expand-story-tasks]").forEach(button => button.addEventListener("click", () => {
      const id = button.dataset.expandStoryTasks;
      if (appState.expandedStoryTaskIds.has(id)) appState.expandedStoryTaskIds.delete(id);
      else appState.expandedStoryTaskIds.add(id);
      renderUserStories(appState.filteredTasks);
    }));
    els.storiesGrid.querySelectorAll("[data-story-task]").forEach(button => button.addEventListener("click", () => {
      const task = appState.allTasks.find(item => item.id === button.dataset.storyTask); if (task) openTaskModal(task);
    }));
    els.storiesGrid.querySelectorAll("[data-story-title]").forEach(button => button.addEventListener("click", () => {
      openTaskEditor(); els.taskUserStoryInput.value = button.dataset.storyId || `legacy:${button.dataset.storyTitle || ""}`; onTaskStoryChange();
      els.taskEditorForm.elements.namedItem("userStoryDescription").value = button.dataset.storyDescription || ""; els.newTaskName.focus();
    }));
    els.storiesGrid.querySelectorAll("[data-archive-story-id]").forEach(button => button.addEventListener("click", () => archiveUserStory(button.dataset.archiveStoryId, button.dataset.archiveStoryTitle)));
    els.storiesGrid.querySelectorAll("[data-edit-story-id]").forEach(button => button.addEventListener("click", () => {
      const story = appState.userStories.find(item => item.id === button.dataset.editStoryId);
      if (story) openStoryEditor(story);
      else {
        const legacy = stories.find(item => item.id === button.dataset.editStoryId);
        if (legacy) openStoryEditor({ id: legacy.id, title: legacy.title, description: legacy.description, lifecycle: legacy.lifecycle, pi: legacy.pi, feature: legacy.feature, startDate: legacy.startDate, endDate: legacy.endDate, acceptanceCriteria: legacy.acceptanceCriteria, legacy: true });
      }
    }));
  }

  async function archiveUserStory(storyId, storyTitle) {
    if (!storyId) {
      window.alert("This legacy story has no stable ID yet. Edit and save it first, then archive it.");
      return;
    }
    const story = appState.userStories.find(item => item.id === storyId);
    const isArchived = story?.archived === true;
    const action = isArchived ? "restore" : "archive";
    if (!window.confirm(`Are you sure you want to ${action} "${storyTitle}"? Its tasks will remain unchanged.`)) return;
    try {
      const now = serverTimestamp();
      if (story) {
        await updateDoc(userStoryReference(storyId), { archived: !isArchived, updatedAt: now });
      } else {
        const legacyTasks = appState.allTasks.filter(task => String(task.raw.userStoryId || "").trim() === storyId);
        const first = legacyTasks[0];
        await setDoc(userStoryReference(storyId), {
          title: storyTitle,
          description: String(first?.raw.userStoryDescription || ""),
          acceptanceCriteria: Array.isArray(first?.raw.acceptanceCriteria) ? first.raw.acceptanceCriteria : [],
          pi: String(first?.raw.pi || ""), feature: String(first?.raw.feature || ""),
          startDate: String(first?.raw.startDate || ""), endDate: String(first?.raw.endDate || ""),
          lifecycle: String(first?.raw.userStoryStatus || "Draft"),
          createdBy: appState.user.uid, createdAt: now, updatedAt: now, archived: !isArchived
        });
      }
    } catch (error) {
      console.error("Could not archive User Story", error);
      window.alert("Could not update this User Story. Check your project permissions and try again.");
    }
  }

  let storyOwnerLoadToken = 0;
  let storyOwnersReady = Promise.resolve();
  function openStoryEditor(story = null) {
    appState.editingStoryId = story?.id || null;
    els.storyEditorForm.reset();
    els.storyEditorTitle.textContent = story ? "Edit User Story" : "Create User Story";
    els.saveStoryBtn.textContent = story ? "Save Changes" : "Create User Story";
    els.storyTitleInput.value = story?.title || "";
    const token = ++storyOwnerLoadToken;
    els.saveStoryBtn.disabled = true;
    storyOwnersReady = populateStoryOwners(story).catch((error) => {
      console.error("Could not load User Story owners", error);
      if (token === storyOwnerLoadToken) els.storyEditorError.textContent = "Could not load owners. Check project membership permissions and try again.";
      return false;
    }).finally(() => {
      if (token === storyOwnerLoadToken) els.saveStoryBtn.disabled = !planningCanEdit();
    });
    els.storyDescriptionInput.value = story?.description || "";
    els.storyCriteriaInput.value = Array.isArray(story?.acceptanceCriteria) ? story.acceptanceCriteria.join("\n") : "";
    refreshPlanningSelectors();
    const storyPI = appState.programIncrements.find((pi) => pi.id === story?.piId || pi.name === story?.pi);
    const storyFeature = appState.features.find((feature) => feature.id === story?.featureId || feature.name === story?.feature);
    els.storyPiInput.value = storyPI?.id || "";
    onPlanningPIChange(els.storyPiInput, els.storyFeatureInput);
    els.storyFeatureInput.value = storyFeature?.id || "";
    els.storyStartDateInput.value = story?.startDate || "";
    els.storyEndDateInput.value = story?.endDate || "";
    els.storyEditorError.textContent = "";
    els.storyEditorModal.classList.add("is-open");
    els.storyEditorModal.setAttribute("aria-hidden", "false");
    els.storyTitleInput.focus();
  }

  function closeStoryEditor() {
    els.storyEditorModal.classList.remove("is-open");
    els.storyEditorModal.setAttribute("aria-hidden", "true");
    appState.editingStoryId = null;
  }

  async function saveUserStory(event) {
    event.preventDefault();
    if (await storyOwnersReady === false) return;
    const title = els.storyTitleInput.value.trim();
    const description = els.storyDescriptionInput.value.trim();
    const criteria = els.storyCriteriaInput.value.split("\n").map(value => value.trim()).filter(Boolean);
    if (!title) { els.storyEditorError.textContent = "Enter a User Story title."; els.storyTitleInput.focus(); return; }
    if (title.length > 160) { els.storyEditorError.textContent = "Title must be 160 characters or fewer."; return; }
    if (description.length > 1500) { els.storyEditorError.textContent = "Description must be 1,500 characters or fewer."; return; }
    if (criteria.length > 50 || criteria.some(value => value.length > 500)) { els.storyEditorError.textContent = "Add up to 50 acceptance criteria, each no longer than 500 characters."; return; }
    const startDate = els.storyStartDateInput.value;
    const endDate = els.storyEndDateInput.value;
    if (startDate && endDate && endDate < startDate) { els.storyEditorError.textContent = "Target date cannot be before the start date."; return; }
    const selectedFeature = appState.features.find((feature) => feature.id === els.storyFeatureInput.value);
    if (!selectedFeature) { els.storyEditorError.textContent = "Select a Feature before saving this User Story."; els.storyFeatureInput.focus(); return; }
    if (els.storyPiInput.value && selectedFeature.piId !== els.storyPiInput.value) { els.storyEditorError.textContent = "The selected Feature belongs to a different PI. Choose a matching PI or Feature."; return; }
    els.saveStoryBtn.disabled = true;
    els.saveStoryBtn.textContent = "Saving...";
    els.storyEditorError.textContent = "";
    const existingStory = appState.userStories.find(item => item.id === appState.editingStoryId);
    const previousTitle = existingStory?.title || "";
    const data = {
      title, description, acceptanceCriteria: criteria,
      owner: els.storyOwnerInput.selectedOptions[0]?.dataset.displayName || "",
      ownerUid: els.storyOwnerInput.value,
      piId: els.storyPiInput.value,
      pi: appState.programIncrements.find((pi) => pi.id === els.storyPiInput.value)?.name || "",
      featureId: els.storyFeatureInput.value,
      feature: appState.features.find((feature) => feature.id === els.storyFeatureInput.value)?.name || "",
      startDate, endDate, lifecycle: appState.userStories.find(item => item.id === appState.editingStoryId)?.lifecycle || "Draft",
      createdBy: existingStory?.createdBy || appState.user.uid, archived: existingStory?.archived === true, updatedAt: serverTimestamp()
    };
    try {
      if (appState.editingStoryId) {
        const existing = existingStory;
        if (existing) {
          await updateDoc(userStoryReference(appState.editingStoryId), data);
          const linked = appState.allTasks.filter(task => String(task.raw.userStoryId || "").trim() === appState.editingStoryId);
          for (let start = 0; start < linked.length; start += 450) {
            const batch = writeBatch(db);
            linked.slice(start, start + 450).forEach(task => batch.update(taskReference(task.id), { userStory: title, userStoryDescription: description, piId: data.piId, pi: data.pi, featureId: data.featureId, feature: data.feature, updatedAt: serverTimestamp() }));
            await batch.commit();
          }
        }
        else {
          // Legacy stories are upgraded into independent records; linked task IDs are preserved.
          const legacyId = appState.editingStoryId;
          await createRecordWithBusinessCode(userStoryCollection(), "story", { ...data, createdAt: serverTimestamp() }, legacyId)
          const linked = appState.allTasks.filter(task => String(task.raw.userStoryId || "") === legacyId || (!task.raw.userStoryId && String(task.raw.userStory || task.story || "").trim() === previousTitle));
          for (let start = 0; start < linked.length; start += 450) {
            const batch = writeBatch(db);
            linked.slice(start, start + 450).forEach(task => batch.update(taskReference(task.id), { userStoryId: legacyId, userStory: title, userStoryDescription: description, piId: data.piId, pi: data.pi, featureId: data.featureId, feature: data.feature, updatedAt: serverTimestamp() }));
            await batch.commit();
          }
        }
      } else {
        data.createdAt = serverTimestamp();
        await createRecordWithBusinessCode(userStoryCollection(), "story", data);
      }
      closeStoryEditor();
    } catch (error) {
      console.error("Could not save User Story", error);
      els.storyEditorError.textContent = "Could not save the User Story. Check project permissions and try again.";
    } finally {
      els.saveStoryBtn.disabled = !planningCanEdit();
      els.saveStoryBtn.textContent = appState.editingStoryId ? "Save Changes" : "Create User Story";
    }
  }

  function renderBoard(tasks) {
    clearBoardColumns();
    const buckets = { todo: [], inprogress: [], done: [] };
    tasks.forEach((task) => buckets[task.statusKey].push(task));

    buckets.todo = sortTasks(buckets.todo, appState.sortBy);
    buckets.inprogress = sortTasks(buckets.inprogress, appState.sortBy);
    buckets.done = sortTasks(buckets.done, appState.sortBy);

    renderColumn(els.todoList, buckets.todo, "No tasks in To Do");
    renderColumn(els.inprogressList, buckets.inprogress, "No tasks in progress");
    renderColumn(els.doneList, buckets.done, "No completed tasks");

    updateColumnHeader(els.todoColumn, els.todoCount, buckets.todo.length, appState.wipLimits.todo);
    updateColumnHeader(els.inprogressColumn, els.inprogressCount, buckets.inprogress.length, appState.wipLimits.inprogress);
    updateColumnHeader(els.doneColumn, els.doneCount, buckets.done.length, appState.wipLimits.done);

    const mTodo = document.getElementById("mobileTodoCount");
    const mInprog = document.getElementById("mobileInprogressCount");
    const mDone = document.getElementById("mobileDoneCount");
    if (mTodo) mTodo.textContent = String(buckets.todo.length);
    if (mInprog) mInprog.textContent = String(buckets.inprogress.length);
    if (mDone) mDone.textContent = String(buckets.done.length);
    if (els.boardView && !els.boardView.dataset.mobileCol) {
      els.boardView.dataset.mobileCol = "todo";
    }
  }

  function renderList(tasks) {
    const sorted = appState.listSort.key === "default"
      ? sortTasks(tasks, appState.sortBy)
      : sortListTasks(tasks, appState.listSort.key, appState.listSort.direction);
    updateListSortHeaders();
    appState.listPage = Math.min(appState.listPage, Math.max(1, Math.ceil(sorted.length / appState.listPageSize)));
    const pageTasks = sorted.slice((appState.listPage - 1) * appState.listPageSize, appState.listPage * appState.listPageSize);
    renderListPagination(sorted.length);
    els.taskTableBody.innerHTML = "";
    els.listSummary.textContent = `${sorted.length} task${sorted.length === 1 ? "" : "s"}`;
    if (sorted.length === 0) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 9;
      cell.textContent = "No tasks match the current filters.";
      row.appendChild(cell);
      els.taskTableBody.appendChild(row);
      updateBulkArchiveControls(sorted);
      return;
    }
    pageTasks.forEach((task) => {
      const row = document.createElement("tr");
      row.tabIndex = 0;
      row.addEventListener("click", () => openTaskModal(task));
      row.addEventListener("keydown", (event) => { if (event.key === "Enter") openTaskModal(task); });
      const selectCell = document.createElement("td");
      selectCell.className = "list-select-cell";
      selectCell.dataset.label = "Select";
      const selectTask = document.createElement("input");
      selectTask.type = "checkbox";
      selectTask.checked = appState.selectedTaskIds.has(task.id);
      selectTask.disabled = !canArchiveTask(task);
      selectTask.setAttribute("aria-label", `Select ${task.task} for archive`);
      if (!canArchiveTask(task)) selectTask.title = "Your access does not allow archiving this task.";
      selectTask.addEventListener("click", (event) => event.stopPropagation());
      selectTask.addEventListener("keydown", (event) => event.stopPropagation());
      selectTask.addEventListener("change", () => {
        if (selectTask.checked) appState.selectedTaskIds.add(task.id);
        else appState.selectedTaskIds.delete(task.id);
        updateBulkArchiveControls(sorted);
      });
      selectCell.appendChild(selectTask);
      row.appendChild(selectCell);
      const taskCell = document.createElement("td");
      taskCell.className = "list-task-cell";
      taskCell.dataset.label = "Task";
      const taskIcon = document.createElement("span");
      taskIcon.className = `list-task-marker status-${task.statusKey}`;
      taskIcon.setAttribute("aria-hidden", "true");
      const taskText = document.createElement("div");
      const taskName = document.createElement("strong");
      taskName.textContent = task.task;
      if (task.code) {
        const codePill = document.createElement("code");
        codePill.className = "list-task-code";
        codePill.textContent = task.code;
        taskName.append(" ", codePill);
      }
      taskText.appendChild(taskName);
      if (task.story && task.story !== "-") {
        const story = document.createElement("span");
        story.textContent = task.story;
        taskText.appendChild(story);
      }
      taskCell.append(taskIcon, taskText);
      row.appendChild(taskCell);

      const listLabels = ["Feature", "PI", "Sprint", "Assignee"];
      [task.feature, task.pi, task.sprint, task.assignee].forEach((value, index) => {
        const cell = document.createElement("td");
        cell.textContent = value;
        cell.dataset.label = listLabels[index];
        if (index === 1 || index === 2) cell.className = "list-compact-value";
        row.appendChild(cell);
      });

      const statusCell = document.createElement("td");
      statusCell.dataset.label = "Status";
      const status = document.createElement("span");
      status.className = `list-status ${task.statusKey}`;
      status.textContent = task.statusLabel;
      statusCell.appendChild(status);
      row.appendChild(statusCell);

      const priorityCell = document.createElement("td");
      priorityCell.dataset.label = "Priority";
      const priority = document.createElement("span");
      priority.className = `list-priority ${String(task.priorityText).toLowerCase().replace(/\s+/g, "-")}`;
      priority.textContent = task.priorityText;
      priorityCell.appendChild(priority);
      row.appendChild(priorityCell);

      const dueCell = document.createElement("td");
      dueCell.className = "list-due-date";
      dueCell.dataset.label = "Due date";
      dueCell.textContent = task.dueDate ? formatDate(task.dueDate) : "—";
      row.appendChild(dueCell);
      els.taskTableBody.appendChild(row);
    });
    updateBulkArchiveControls(sorted);
  }

  function canArchiveTask(task) {
    if (appState.isAdmin) return true;
    if (appState.activeProjectId === "default") return task.raw.createdBy === appState.user.uid;
    const active = appState.projects.find((project) => project.id === appState.activeProjectId);
    return Boolean(active && ["owner", "editor"].includes(active.role));
  }

  function updateBulkArchiveControls(visibleTasks = appState.filteredTasks) {
    const archivable = visibleTasks.filter(canArchiveTask);
    const selected = archivable.filter((task) => appState.selectedTaskIds.has(task.id));
    els.archiveSelectedTasksBtn.disabled = selected.length === 0;
    els.archiveSelectedTasksBtn.textContent = selected.length ? `Archive selected (${selected.length})` : "Archive selected";
    els.applyBulkStatusBtn.disabled = selected.length === 0;
    els.applyBulkStatusBtn.textContent = selected.length ? `Update status (${selected.length})` : "Update status";
    els.selectAllTasks.checked = archivable.length > 0 && selected.length === archivable.length;
    els.selectAllTasks.indeterminate = selected.length > 0 && selected.length < archivable.length;
    els.selectAllTasks.disabled = archivable.length === 0;
  }

  function toggleAllVisibleTasks(event) {
    const archivable = appState.filteredTasks.filter(canArchiveTask);
    archivable.forEach((task) => {
      if (event.target.checked) appState.selectedTaskIds.add(task.id);
      else appState.selectedTaskIds.delete(task.id);
    });
    renderList(appState.filteredTasks);
  }

  async function updateSelectedTaskStatuses() {
    const selected = appState.allTasks.filter((task) => appState.selectedTaskIds.has(task.id) && canArchiveTask(task));
    if (!selected.length) return;

    const statusByKey = { todo: "To Do", inprogress: "In Progress", done: "Done" };
    const nextStatus = statusByKey[els.bulkTaskStatus.value];
    if (!nextStatus) return;

    const unchanged = selected.filter((task) => task.status !== nextStatus);
    if (!unchanged.length) {
      window.alert("The selected tasks already have that status.");
      return;
    }
    if (!window.confirm(`Move ${unchanged.length} selected task${unchanged.length === 1 ? "" : "s"} to "${nextStatus}"?`)) return;

    els.applyBulkStatusBtn.disabled = true;
    els.applyBulkStatusBtn.textContent = "Updating...";
    try {
      for (let start = 0; start < unchanged.length; start += 450) {
        const batch = writeBatch(db);
        unchanged.slice(start, start + 450).forEach((task) => {
          batch.update(taskReference(task.id), { status: nextStatus, updatedAt: serverTimestamp() });
        });
        await batch.commit();
      }
      appState.selectedTaskIds.clear();
    } catch (error) {
      console.error("Could not update selected task statuses", error);
      window.alert("Some selected tasks could not be updated. Please review the board and try again.");
    } finally {
      updateBulkArchiveControls();
    }
  }

  async function archiveSelectedTasks() {
    const selected = appState.allTasks.filter((task) => appState.selectedTaskIds.has(task.id) && canArchiveTask(task));
    if (!selected.length) return;
    if (!window.confirm(`Archive ${selected.length} selected task${selected.length === 1 ? "" : "s"}? You can retain the records in Firestore, but they will be hidden from active views.`)) return;
    els.archiveSelectedTasksBtn.disabled = true;
    els.archiveSelectedTasksBtn.textContent = "Archiving...";
    try {
      for (let start = 0; start < selected.length; start += 500) {
        const batch = writeBatch(db);
        selected.slice(start, start + 500).forEach((task) => {
          batch.update(taskReference(task.id), { archived: true, updatedAt: serverTimestamp() });
        });
        await batch.commit();
      }
      appState.selectedTaskIds.clear();
    } catch (error) {
      console.error("Could not archive selected tasks", error);
      window.alert("Some selected tasks could not be archived. Please try again.");
      updateBulkArchiveControls();
    }
  }

  function sortTasks(tasks, sortBy) {
    const cloned = [...tasks];
    if (sortBy === "default") return cloned.sort((a, b) => a.originalIndex - b.originalIndex);
    if (sortBy === "dueDate") return cloned.sort((a, b) => compareDueDates(a, b) || a.originalIndex - b.originalIndex);
    if (sortBy === "priority") return cloned.sort((a, b) => comparePriority(a, b) || a.originalIndex - b.originalIndex);
    if (sortBy === "assignee") return cloned.sort((a, b) => a.assignee.localeCompare(b.assignee) || a.originalIndex - b.originalIndex);
    if (sortBy === "task") return cloned.sort((a, b) => a.task.localeCompare(b.task) || a.originalIndex - b.originalIndex);
    return cloned;
  }

  function sortListTasks(tasks, key, direction) {
    const multiplier = direction === "desc" ? -1 : 1;
    const textCompare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    const statusRank = { todo: 0, inprogress: 1, done: 2 };
    const priorityRank = { high: 0, medium: 1, low: 2, none: 3 };
    return [...tasks].sort((a, b) => {
      let comparison = 0;
      if (key === "dueDate") comparison = compareDueDates(a, b);
      else if (key === "status") comparison = (statusRank[a.statusKey] ?? 99) - (statusRank[b.statusKey] ?? 99);
      else if (key === "priority") comparison = (priorityRank[a.priority] ?? 99) - (priorityRank[b.priority] ?? 99);
      else comparison = textCompare.compare(String(a[key] || ""), String(b[key] || ""));
      return comparison ? comparison * multiplier : a.originalIndex - b.originalIndex;
    });
  }

  function updateListSortHeaders() {
    document.querySelectorAll(".list-sort-button").forEach((button) => {
      const active = button.dataset.listSort === appState.listSort.key;
      const direction = appState.listSort.direction;
      const header = button.closest("th");
      header?.setAttribute("aria-sort", active ? (direction === "asc" ? "ascending" : "descending") : "none");
      button.classList.toggle("is-active", active);
      const indicator = button.querySelector("span");
      if (indicator) indicator.textContent = active ? (direction === "asc" ? "↑" : "↓") : "↕";
    });
  }

  function compareDueDates(a, b) {
    if (a.dueDate && b.dueDate) return a.dueDate.getTime() - b.dueDate.getTime();
    if (!a.dueDate && b.dueDate) return 1;
    if (a.dueDate && !b.dueDate) return -1;
    return 0;
  }

  function comparePriority(a, b) {
    const rank = { high: 0, medium: 1, low: 2, none: 3 };
    return rank[a.priority] - rank[b.priority];
  }

  function updateColumnHeader(columnEl, countEl, count, limit) {
    const hasLimit = Number.isInteger(limit);
    const breached = hasLimit && count > limit;
    countEl.textContent = hasLimit ? `${count}/${limit}` : String(count);
    columnEl.classList.toggle("wip-breach", breached);
    columnEl.title = breached ? `WIP exceeded: ${count} tasks, limit ${limit}` : "";
  }

  function clearBoardColumns() {
    [els.todoList, els.inprogressList, els.doneList].forEach((list) => {
      list.innerHTML = "";
    });
  }

  function renderColumn(columnElement, tasks, emptyLabel) {
    if (tasks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-column";
      empty.setAttribute("role", "status");
      const label = document.createElement("span");
      label.textContent = appState.allTasks.length === 0 && columnElement === els.todoList
        ? "No tasks yet — create your first task to get started"
        : emptyLabel;
      empty.appendChild(label);
      if (appState.allTasks.length === 0 && columnElement === els.todoList && planningCanEdit()) {
        const cta = document.createElement("button");
        cta.type = "button";
        cta.className = "empty-column-cta";
        cta.textContent = "+ Create first task";
        cta.addEventListener("click", () => openTaskEditor(null));
        empty.appendChild(cta);
      }
      columnElement.appendChild(empty);
      return;
    }
    tasks.forEach((task) => columnElement.appendChild(createTaskCard(task)));
  }

  function createTaskCard(task) {
    const card = document.createElement("article");
    card.className = `card ${task.overdue ? "overdue" : ""}`;
    const canDrag = planningCanEdit() || appState.activeProjectId === "default";
    card.draggable = canDrag;
    card.dataset.taskId = task.id;

    const priorityClass = task.priority !== "none" ? task.priority : "";
    const priorityLabel = task.priority !== "none" ? task.priorityText : "No Priority";
    const overdueBadge = task.overdue ? '<span class="overdue-badge">Overdue</span>' : "";
    const dragHandle = canDrag ? '<span class="card-drag-handle" aria-hidden="true" title="Drag to move">⋮⋮</span>' : "";
    const storyMarkup = task.story && task.story !== "-"
      ? `<p class="card-story">${escapeHtml(task.story)}</p>`
      : "";
    const subtasks = Array.isArray(task.raw?.subtasks) ? task.raw.subtasks : [];
    const doneSubtasks = subtasks.filter((item) => item && item.done).length;
    const deps = Array.isArray(task.raw?.dependencies) ? task.raw.dependencies : [];
    const subtaskBadge = subtasks.length ? `<span class="card-meta-pill" title="Subtasks complete">☑ ${doneSubtasks}/${subtasks.length}</span>` : "";
    const depBadge = deps.length ? `<span class="card-meta-pill" title="Dependencies">🔗 ${deps.length}</span>` : "";

    card.innerHTML = `
      <div class="task-card-identity"><span>TASK ID</span><code>${escapeHtml(task.code || "Legacy / not assigned")}</code>${dragHandle}</div>
      <h4 class="card-title">${escapeHtml(task.task)}</h4>
      ${storyMarkup}
      <div class="card-grid">
        <span><b>Feature:</b> ${escapeHtml(task.feature)}</span>
        <span><b>Assignee:</b> ${escapeHtml(task.assignee)}</span>
        <span><b>Sprint:</b> ${escapeHtml(task.sprint)}</span>
        <span><b>Points:</b> ${escapeHtml(formatPointsLabel(task.storyPoints))}</span>
      </div>
      <div class="card-footer">
        <span class="priority-badge ${priorityClass}">${escapeHtml(priorityLabel)}</span>
        ${overdueBadge}${subtaskBadge}${depBadge}
      </div>
    `;

    setCardAccent(card, task.priority, task.statusKey);
    card.addEventListener("dragstart", () => {
      appState.dragTaskId = task.id;
      card.style.opacity = "0.5";
    });
    card.addEventListener("dragend", () => {
      appState.dragTaskId = null;
      card.style.opacity = "1";
    });
    card.addEventListener("touchcancel", () => {
      appState.dragTaskId = null;
      card.style.opacity = "1";
    });
    card.addEventListener("click", () => openTaskModal(task));
    return card;
  }

  function setCardAccent(card, priority, statusKey) {
    const byPriority = { high: "#d65555", medium: "#df8f15", low: "#1f9b66" };
    const byStatus = { todo: "#b38606", inprogress: "#1671cf", done: "#0f8b58" };
    card.style.borderLeftColor = byPriority[priority] || byStatus[statusKey] || "#adb6c6";
  }

  function onListDragOver(event) {
    event.preventDefault();
    event.currentTarget.classList.add("is-drop-target");
  }

  function onListDragLeave(event) {
    event.currentTarget.classList.remove("is-drop-target");
  }

  async function onListDrop(event) {
    event.preventDefault();
    const list = event.currentTarget;
    list.classList.remove("is-drop-target");
    const targetStatus = list.dataset.status;
    if (!appState.dragTaskId || !COLUMN_KEYS.includes(targetStatus)) return;

    await updateTaskStatus(appState.dragTaskId, targetStatus);
  }

  async function updateTaskStatus(taskId, statusKey) {
    const task = appState.allTasks.find((item) => item.id === taskId);
    if (!task) return;
    const nextLabel = statusDisplay(statusKey);
    if (task.statusLabel === nextLabel) return true;
    try {
      await updateDoc(taskReference(taskId), {
        status: nextLabel,
        updatedAt: serverTimestamp()
      });
      await logTaskActivity(task, `Changed status: ${task.statusLabel} → ${nextLabel}`);
      showToast(`Moved "${task.task}" to ${nextLabel}`, "success");
      return true;
    } catch (error) {
      console.error("Could not update task status", error);
      showToast("Your access does not allow this task update.", "error");
      return false;
    }
  }

  async function saveModalStatus() {
    if (!appState.viewedTaskId) return;
    const statusKey = els.taskStatusSelect.value;
    els.saveStatusBtn.disabled = true;
    els.saveStatusBtn.textContent = "Saving...";
    try {
      const saved = await updateTaskStatus(appState.viewedTaskId, statusKey);
      if (saved) closeModal();
    } finally {
      els.saveStatusBtn.disabled = false;
      els.saveStatusBtn.textContent = "Save Status";
    }
  }

  function updateStats(tasks) {
    const total = tasks.length;
    const done = tasks.filter((task) => task.statusKey === "done").length;
    const inProgress = tasks.filter((task) => task.statusKey === "inprogress").length;
    const todo = tasks.filter((task) => task.statusKey === "todo").length;
    const completion = total === 0 ? 0 : Math.round((done / total) * 100);
    els.totalTasks.textContent = String(total);
    els.completedPercent.textContent = `${completion}%`;
    const doneCountHint = document.getElementById("doneCountHint");
    if (doneCountHint) doneCountHint.textContent = `${done} done · ${total} total`;
    els.inProgressCount.textContent = String(inProgress);
    els.todoStat.textContent = String(todo);
    els.progressLabel.textContent = `${completion}%`;
    els.progressBar.style.width = `${completion}%`;
  }

  function renderInsights() {
    renderSprintLegend();
    renderSprintCalendar();
    const activeSprint = getActiveSprintMeta();
    const sprintTasks = activeSprint ? activeSprint.tasks : [];
    updateAgileMetrics(sprintTasks, activeSprint);
    renderSprintWorkload(sprintTasks);
    renderVelocity();
    renderSprintAnalytics();
  }

  function getActiveSprintMeta() {
    let pool = [...appState.sprintCatalog];
    if (appState.filters.pi !== "all") pool = pool.filter((s) => s.pi === appState.filters.pi);
    if (appState.filters.sprint !== "all") pool = pool.filter((s) => s.sprint === appState.filters.sprint);
    const today = new Date(); today.setHours(0,0,0,0);
    const dated = pool.filter((s) => s.startDate && s.endDate);
    const active = dated.find((s) => today >= s.startDate && today <= s.endDate);
    return active || [...dated].sort((a,b) => (a.startDate?.getTime() || 0) - (b.startDate?.getTime() || 0)).at(-1) || pool.at(-1) || null;
  }

  function updateAgileMetrics(sprintTasks, sprintMeta) {
    const committed = sprintTasks.reduce((sum, task) => sum + pointsOf(task), 0);
    const completedTasks = sprintTasks.filter((task) => task.statusKey === "done");
    const completed = completedTasks.reduce((sum, task) => sum + pointsOf(task), 0);
    const remaining = Math.max(0, committed - completed);
    const overdue = sprintTasks.filter((task) => task.overdue && task.statusKey !== "done").length;
    const doneCount = completedTasks.length;
    const progress = sprintTasks.length ? Math.round(doneCount / sprintTasks.length * 100) : 0;
    const fmt = (date) => date ? formatDate(date) : "Dates not set";
    els.committedPoints.textContent = String(committed);
    els.completedPoints.textContent = String(completed);
    els.remainingPoints.textContent = String(remaining);
    els.overdueOpen.textContent = String(overdue);
    els.reportSprintTitle.textContent = sprintMeta ? `${sprintMeta.sprint} · ${sprintMeta.pi}` : "No sprint selected";
    els.reportSprintSubtitle.textContent = sprintMeta
      ? `${fmt(sprintMeta.startDate)} – ${fmt(sprintMeta.endDate)} · ${sprintTasks.length} tasks in scope`
      : "Assign sprint dates to tasks to generate sprint reporting.";
    els.reportCompletion.textContent = `${progress}%`;
    els.reportCompletionBar.style.width = `${progress}%`;
    els.reportProgressSummary.textContent = `${doneCount} of ${sprintTasks.length} tasks complete`;
    els.reportEffortCompletion.textContent = `${completed} / ${committed} points`;
  }

  function renderSprintWorkload(tasks) {
    const groups = [
      { key: "todo", label: "To do", color: "todo" },
      { key: "inprogress", label: "In progress", color: "progress" },
      { key: "done", label: "Done", color: "done" }
    ];
    const total = tasks.length;
    els.reportStatusBreakdown.innerHTML = groups.map((group) => {
      const count = tasks.filter((task) => task.statusKey === group.key).length;
      const percentage = total ? Math.round(count / total * 100) : 0;
      return `<div class="report-status-row"><div class="report-status-copy"><span><i class="report-dot ${group.color}"></i>${group.label}</span><strong>${count} <small>(${percentage}%)</small></strong></div><div class="report-status-track"><span class="${group.color}" style="width:${percentage}%"></span></div></div>`;
    }).join("");
    if (!total) els.reportStatusBreakdown.innerHTML = '<p class="report-empty-hint">No tasks are assigned to the selected sprint.</p>';
  }

  function renderVelocity() {
    if (!els.velocityChart || typeof window.Chart === "undefined") return;
    if (appState.charts.velocity) { appState.charts.velocity.destroy(); appState.charts.velocity = null; }
    let sprints = [...appState.sprintCatalog].filter((s) => s.startDate && s.endDate);
    if (appState.filters.pi !== "all") sprints = sprints.filter((s) => s.pi === appState.filters.pi);
    sprints = sprints.filter((s) => s.tasks.length > 0).slice(-8);
    els.velocityEmpty.hidden = sprints.length > 0;
    els.velocityChart.closest(".report-chart-wrap").classList.toggle("is-empty", sprints.length === 0);
    const labels = sprints.map((s) => `${s.sprint}`);
    const committed = sprints.map((s) => s.tasks.reduce((sum,t) => sum + pointsOf(t),0));
    const completed = sprints.map((s) => s.tasks.filter((t) => t.statusKey === "done").reduce((sum,t) => sum + pointsOf(t),0));
    appState.charts.velocity = new window.Chart(els.velocityChart, {
      type: "bar",
      data: { labels, datasets: [
        { label: "Total scope (points)", data: committed, backgroundColor: "#c9dafa", borderRadius: 5 },
        { label: "Completed (points)", data: completed, backgroundColor: "#2365c8", borderRadius: 5 }
      ]},
      options: { responsive:true, maintainAspectRatio:false,
        plugins:{ legend:{position:"bottom",labels:{usePointStyle:true,boxWidth:8}}, tooltip:{callbacks:{afterBody:(items)=>{const sprint=sprints[items[0]?.dataIndex];return sprint?[ `PI: ${sprint.pi}`,`Dates: ${sprint.startDate.toLocaleDateString()} – ${sprint.endDate.toLocaleDateString()}`,`Tasks: ${sprint.tasks.length}`]:[];}}}},
        scales:{y:{beginAtZero:true,title:{display:true,text:"Story points"},ticks:{precision:0}},x:{grid:{display:false}}}
      }
    });
  }

  function renderSprintAnalytics() {
    const root = document.getElementById("sprintAnalytics");
    if (!root) return;
    const sprints = [...appState.sprints].filter((s) => s.startDate && s.endDate)
      .sort((a, b) => String(a.endDate).localeCompare(String(b.endDate)));
    sprints.forEach((sprint) => loadSprintSnapshots(sprint.id));
    const rows = sprints.map((sprint) => {
      const history = appState.sprintSnapshots[sprint.id] || [];
      const finalSnapshot = history.filter((item) => String(item.date || "") <= String(sprint.endDate))
        .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] || null;
      const completedStatus = /^(completed|complete|closed|done)$/i.test(String(sprint.status || "").replaceAll("_", " ").trim());
      const tasks = appState.allTasks.filter((task) => !task.archived && taskBelongsToSprint(task, sprint));
      const currentPoints = tasks.reduce((sum, task) => sum + pointsOf(task), 0);
      const currentCompleted = tasks.filter((task) => task.statusKey === "done")
        .reduce((sum, task) => sum + pointsOf(task), 0);
      return { sprint, history, finalSnapshot, completedStatus, tasks, currentPoints, currentCompleted };
    });
    const completed = rows.filter((row) => row.completedStatus);
    const measurable = completed.filter((row) => row.finalSnapshot && Number.isFinite(Number(row.finalSnapshot.totalPoints)) && Number.isFinite(Number(row.finalSnapshot.completedPoints)));
    const average = measurable.length ? measurable.reduce((sum, row) => sum + Number(row.finalSnapshot.completedPoints), 0) / measurable.length : null;
    const averageRate = measurable.length ? measurable.reduce((sum, row) => {
      const total = Number(row.finalSnapshot.totalPoints) || 0;
      return sum + (total > 0 ? Number(row.finalSnapshot.completedPoints) / total * 100 : 0);
    }, 0) / measurable.length : null;
    const trend = rows.filter((row) => row.finalSnapshot).slice(-6);
    const metric = (label, value, note) => '<article class="sprint-analytics-kpi"><span>' + escapeHtml(label) + '</span><strong>' + escapeHtml(value) + '</strong><small>' + escapeHtml(note) + '</small></article>';
    const fmtPoints = (value) => Number(value).toLocaleString(undefined, {maximumFractionDigits: 1});
    const kpis = [
      metric("Average velocity", average === null ? "—" : fmtPoints(average) + " pts", measurable.length ? "Completed points per completed sprint · " + measurable.length + " measured" : "Needs completed sprints with a saved snapshot"),
      metric("Average completion", averageRate === null ? "—" : Math.round(averageRate) + "%", measurable.length ? "Mean points completed ÷ points committed" : "No measurable completed sprint history"),
      metric("Completed sprints", String(completed.length), measurable.length + " with final snapshot data"),
      metric("Latest measured delivery", trend.length ? fmtPoints(Number(trend[trend.length - 1].finalSnapshot.completedPoints) || 0) + " pts" : "—", trend.length ? trend[trend.length - 1].sprint.name : "Daily snapshots build history from now on")
    ].join("");
    const maxDone = Math.max(1, ...trend.map((item) => Number(item.finalSnapshot.completedPoints) || 0));
    const chart = trend.length ? '<div class="sprint-analytics-bars" role="img" aria-label="Completed points by sprint">' + trend.map((row) => {
      const snapshot = row.finalSnapshot;
      const total = Math.max(0, Number(snapshot.totalPoints) || 0);
      const done = Math.max(0, Number(snapshot.completedPoints) || 0);
      const height = Math.max(3, Math.round(done / maxDone * 100));
      const rate = total > 0 ? Math.round(done / total * 100) : 0;
      return '<div class="sprint-analytics-bar-item"><div class="sprint-analytics-bar-value">' + fmtPoints(done) + '</div><div class="sprint-analytics-bar-track"><span style="height:' + height + '%"></span></div><strong>' + escapeHtml(row.sprint.name) + '</strong><small>' + rate + '% of scope</small></div>';
    }).join("") + '</div>' : '<div class="sprint-analytics-empty">No daily sprint snapshots are available yet. Keep the planner open during sprint activity; it records one snapshot per sprint per local calendar day.</div>';
    const tableRows = rows.slice(-8).reverse().map((row) => {
      const snap = row.finalSnapshot;
      const total = snap ? Number(snap.totalPoints) || 0 : null;
      const done = snap ? Number(snap.completedPoints) || 0 : null;
      const rate = total > 0 ? Math.round(done / total * 100) + "%" : total === 0 ? "0%" : "—";
      const label = row.completedStatus ? (snap ? "Measured" : "No final snapshot") : (snap ? "Snapshot available" : "In progress");
      return '<tr><td><strong>' + escapeHtml(row.sprint.name) + '</strong><small>' + escapeHtml(row.sprint.startDate + " – " + row.sprint.endDate) + '</small></td><td>' + (total === null ? "—" : fmtPoints(total)) + '</td><td>' + (done === null ? "—" : fmtPoints(done)) + '</td><td>' + rate + '</td><td><span class="sprint-analytics-status ' + (snap ? "is-measured" : "") + '">' + escapeHtml(label) + '</span></td></tr>';
    }).join("");
    root.innerHTML = '<div class="sprint-analytics-kpis">' + kpis + '</div><section class="sprint-analytics-chart-panel"><header><div><h3>Delivery trend</h3><p>Completed points at the latest recorded snapshot on or before each sprint end date</p></div><span class="sprint-analytics-chart-unit">STORY POINTS</span></header>' + chart + '</section><section class="sprint-analytics-table-panel"><header><div><h3>Sprint outcomes</h3><p>Up to eight most recent dated sprints · missing history stays unavailable</p></div></header><div class="sprint-analytics-table-scroll"><table><thead><tr><th>Sprint</th><th>Committed</th><th>Completed</th><th>Completion</th><th>Data quality</th></tr></thead><tbody>' + (tableRows || '<tr><td colspan="5">Add sprint metadata with start and end dates to begin tracking outcomes.</td></tr>') + '</tbody></table></div></section><p class="sprint-analytics-footnote">Velocity uses saved daily snapshots, not current task status retroactively. Average velocity includes only sprints marked Completed/Closed/Done that have a snapshot on or before the sprint end date. Existing history is not backfilled.</p>';
  }

  function renderSprintLegend() {
    els.sprintLegend.innerHTML = "";
    const monthSprints = getSprintsForSelectedMonth();
    if (monthSprints.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sprint-empty-state";
      const title = document.createElement("strong");
      title.textContent = "No sprint scheduled";
      const detail = document.createElement("span");
      detail.textContent = "Choose another month or add sprint dates to tasks to populate this calendar.";
      empty.append(title, detail);
      els.sprintLegend.appendChild(empty);
      return;
    }

    monthSprints.forEach((sprint) => {
      const chip = document.createElement("button");
      chip.className = "sprint-chip";
      chip.type = "button";
      const done = sprint.tasks.filter((t) => t.statusKey === "done").length;
      chip.textContent = `${sprint.sprint} (${done}/${sprint.tasks.length})`;
      chip.addEventListener("click", () => {
        els.sprintFilter.value = sprint.sprint;
        appState.filters.sprint = sprint.sprint;
        persistPreferences();
        applyFiltersAndRender();
      });
      els.sprintLegend.appendChild(chip);
    });
  }

  function getSprintsForSelectedMonth() {
    const [yearText, monthText] = appState.calendarMonth.split("-");
    const year = Number(yearText);
    const month = Number(monthText) - 1;
    const target = new Date(year, month, 1);

    return appState.sprintCatalog.filter((sprint) => {
      if (!sprint.startDate || !sprint.endDate) return false;
      const sprintStartMonth = new Date(sprint.startDate.getFullYear(), sprint.startDate.getMonth(), 1);
      const sprintEndMonth = new Date(sprint.endDate.getFullYear(), sprint.endDate.getMonth(), 1);
      return target >= sprintStartMonth && target <= sprintEndMonth;
    });
  }

  function renderSprintCalendar() {
    els.sprintCalendar.innerHTML = "";
    const [yearText, monthText] = appState.calendarMonth.split("-");
    const year = Number(yearText);
    const month = Number(monthText) - 1;

    ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].forEach((label) => {
      const head = document.createElement("div");
      head.className = "cal-head";
      head.textContent = label;
      els.sprintCalendar.appendChild(head);
    });

    const first = new Date(year, month, 1);
    const last = new Date(year, month + 1, 0);
    const leading = first.getDay();
    const totalCells = Math.ceil((leading + last.getDate()) / 7) * 7;

    for (let i = 0; i < totalCells; i += 1) {
      const dayNumber = i - leading + 1;
      const current = new Date(year, month, dayNumber);
      const inMonth = current.getMonth() === month;

      const day = document.createElement("div");
      const today = new Date();
      const isToday = inMonth
        && current.getFullYear() === today.getFullYear()
        && current.getMonth() === today.getMonth()
        && current.getDate() === today.getDate();
      day.className = `cal-day ${inMonth ? "" : "muted"}${isToday ? " is-today" : ""}`;
      if (isToday) day.setAttribute("aria-current", "date");

      const num = document.createElement("div");
      num.className = "cal-day-num";
      num.textContent = String(current.getDate());
      day.appendChild(num);

      const sprints = sprintsOnDate(current);
      if (sprints.length > 0) {
        const stack = document.createElement("div");
        stack.className = "cal-sprints";

        sprints.slice(0, 2).forEach((sprint) => {
          const pill = document.createElement("span");
          pill.className = "cal-pill";
          pill.textContent = sprint.sprint;
          stack.appendChild(pill);
        });

        if (sprints.length > 2) {
          const extra = document.createElement("span");
          extra.className = "cal-pill";
          extra.textContent = `+${sprints.length - 2} more`;
          stack.appendChild(extra);
        }

        day.appendChild(stack);
      }

      els.sprintCalendar.appendChild(day);
    }
  }

  function sprintsOnDate(date) {
    const current = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    return appState.sprintCatalog.filter((sprint) => {
      if (!sprint.startDate || !sprint.endDate) return false;
      const start = new Date(sprint.startDate.getFullYear(), sprint.startDate.getMonth(), sprint.startDate.getDate());
      const end = new Date(sprint.endDate.getFullYear(), sprint.endDate.getMonth(), sprint.endDate.getDate());
      return current >= start && current <= end;
    });
  }

  function setActiveView(view, persist = true) {
    appState.activeView = ["dashboard", "board", "list", "stories", "sprintPlanning", "pis", "features", "insights", "knowledge", "profile"].includes(view) ? view : "dashboard";
    document.documentElement.dataset.initialView = appState.activeView;
    document.documentElement.dataset.activeView = appState.activeView;
    if (els.appShell) els.appShell.dataset.activeView = appState.activeView;
    const dashboard = appState.activeView === "dashboard";
    const board = appState.activeView === "board", list = appState.activeView === "list", stories = appState.activeView === "stories", sprintPlanning = appState.activeView === "sprintPlanning";
    const pis = appState.activeView === "pis", features = appState.activeView === "features";
    const insights = appState.activeView === "insights", knowledge = appState.activeView === "knowledge", profile = appState.activeView === "profile";
    els.dashboardView?.classList.toggle("is-hidden", !dashboard);
    els.dashboardViewBtn?.classList.toggle("is-active", dashboard);
    els.portfolioHero?.classList.toggle("is-hidden", !dashboard);
    els.overviewStats?.classList.toggle("is-hidden", !dashboard);
    els.boardView.classList.toggle("is-hidden", !board);
    document.querySelector(".controls-panel")?.classList.toggle("is-hidden", !board);
    els.listView.classList.toggle("is-hidden", !list);
    els.storiesView.classList.toggle("is-hidden", !stories);
    els.sprintPlanningView?.classList.toggle("is-hidden", !sprintPlanning);
    els.sprintPlanningViewBtn?.classList.toggle("is-active", sprintPlanning);
    if (sprintPlanning) renderSprintPlanning();
    els.piManagementView?.classList.toggle("is-hidden", !pis);
    els.featuresManagementView?.classList.toggle("is-hidden", !features);
    els.piViewBtn?.classList.toggle("is-active", pis);
    els.featuresViewBtn?.classList.toggle("is-active", features);
    els.insightsView.classList.toggle("is-hidden", !insights);
    els.knowledgeView?.classList.toggle("is-hidden", !knowledge);
    els.knowledgeViewBtn?.classList.toggle("is-active", knowledge);
    els.profileView.classList.toggle("is-hidden", !profile);
    els.boardViewBtn.classList.toggle("is-active", board);
    els.listViewBtn.classList.toggle("is-active", list);
    els.storiesViewBtn.classList.toggle("is-active", stories);
    els.insightsViewBtn.classList.toggle("is-active", insights);
    els.profileViewBtn.classList.toggle("is-active", profile);
    if (persist) persistPreferences();
  }



  function sprintSnapshotCollection(sprintId) {
    return appState.activeProjectId === "default"
      ? collection(db, "plannerSprints", sprintId, "dailySnapshots")
      : collection(db, "plannerProjects", appState.activeProjectId, "sprints", sprintId, "dailySnapshots");
  }

  function recordDailySprintSnapshots() {
    if (!appState.user || !appState.sprints.length || !planningCanEdit()) return;
    const now = new Date();
    const date = [now.getFullYear(), String(now.getMonth()+1).padStart(2,"0"), String(now.getDate()).padStart(2,"0")].join("-");
    const projectId = appState.activeProjectId;
    for (const sprint of appState.sprints) {
      const sprintTasks = appState.allTasks.filter((task) => taskBelongsToSprint(task, sprint) && !task.archived);
      if (!sprintTasks.length) continue;
      const points = (task) => Math.max(0, Number(task.raw?.storyPoints ?? task.raw?.points ?? task.raw?.estimate ?? task.storyPoints) || 0);
      const status = (task) => task.statusKey || normalizeStatus(task.status || task.raw?.status || task.raw?.Status);
      const doneTasks = sprintTasks.filter((task) => status(task) === "done");
      const totalPoints = sprintTasks.reduce((sum, task) => sum + points(task), 0);
      const completedPoints = doneTasks.reduce((sum, task) => sum + points(task), 0);
      const payload = {
        date, sprintId:sprint.id, sprintName:sprint.name, projectId,
        taskCount:sprintTasks.length, totalPoints, completedPoints, remainingPoints:totalPoints-completedPoints,
        todoCount:sprintTasks.filter((task)=>status(task)==="todo").length,
        inProgressCount:sprintTasks.filter((task)=>status(task)==="inprogress").length,
        doneCount:doneTasks.length, recordedBy:appState.user.uid, recordedAt:serverTimestamp()
      };
      setDoc(doc(sprintSnapshotCollection(sprint.id), date), payload, {merge:true})
        .then(() => {
          delete appState.sprintSnapshotLoads[sprint.id];
          if (appState.activeProjectId === projectId) renderSprintPlanning();
        })
        .catch((error) => console.error("Could not record daily sprint progress", error));
    }
  }

  function loadSprintSnapshots(sprintId) {
    if (!sprintId || appState.sprintSnapshotLoads[sprintId]) return;
    appState.sprintSnapshotLoads[sprintId] = true;
    const projectId = appState.activeProjectId;
    getDocs(query(sprintSnapshotCollection(sprintId), orderBy("date", "asc"))).then((snapshot) => {
      if (appState.activeProjectId !== projectId) return;
      appState.sprintSnapshots[sprintId] = snapshot.docs.map((item) => ({id:item.id,...item.data()}))
        .sort((a,b)=>String(a.date).localeCompare(String(b.date)));
      renderDashboardCharts();
      renderSprintPlanning();
      renderSprintAnalytics();
    }).catch((error) => {
      delete appState.sprintSnapshotLoads[sprintId];
      console.error("Could not load sprint history", error);
    });
  }

  function renderSprintExecution(selected, sprintTasks, sprintMetadata, canEdit) {
    const board = els.sprintExecutionBoard, summary = els.sprintBurndownSummary, chart = els.sprintBurndownChart;
    if (!board || !summary || !chart) return;
    if (selected === "all") {
      if (appState.charts.sprintBurndown) {
        appState.charts.sprintBurndown.destroy();
        appState.charts.sprintBurndown = null;
      }
      board.innerHTML = '<div class="planning-empty execution-empty">Choose a specific sprint above to manage execution.</div>';
      summary.innerHTML = '<div class="execution-summary-item"><span>Selected sprint</span><strong>All sprint work</strong></div>';
      chart.innerHTML = '<div class="execution-chart-empty">Select one sprint to view its planned burndown.</div>';
      return;
    }
    const columns = [{key:"todo",title:"To do"},{key:"inprogress",title:"In progress"},{key:"done",title:"Done"}];
    const points = (task) => Math.max(0, Number(task.raw?.storyPoints ?? task.raw?.points ?? task.raw?.estimate ?? task.storyPoints) || 0);
    const taskStatus = (task) => COLUMN_KEYS.includes(task.statusKey) ? task.statusKey : normalizeStatus(task.status || task.raw?.status || task.raw?.Status);
    let boardMarkup;
    try {
      boardMarkup = columns.map((column) => {
      const items = sprintTasks.filter((task) => taskStatus(task) === column.key);
      return '<section class="execution-column"><header><h4>' + column.title + '</h4><span class="execution-column-count">' + items.length + '</span></header><div class="execution-column-meta">' + items.reduce((sum, task) => sum + points(task), 0) + ' story points</div>' +
        (items.length ? items.map((task) => '<article class="execution-task"><div class="execution-task-top"><span class="planning-task-id">' + escapeHtml(task.code || "Legacy") + '</span><span class="execution-task-points">' + escapeHtml(formatPointsLabel(points(task))) + '</span></div><h5>' + escapeHtml(task.task || task.title || "Untitled task") + '</h5><p>' + escapeHtml(task.assignee || "Unassigned") + '</p><label class="execution-status-control"><span>Move to</span><select data-execution-status="' + escapeHtml(task.id) + '"' + (canEdit ? "" : " disabled") + '>' + columns.map((option) => '<option value="' + option.key + '"' + (option.key === column.key ? " selected" : "") + '>' + option.title + '</option>').join("") + '</select></label></article>').join("") : '<div class="execution-column-empty">No tasks in this stage</div>') + '</section>';
      }).join("");
    } catch (error) {
      console.error("Could not render sprint execution board", error);
      boardMarkup = '<div class="planning-empty execution-empty">Sprint tasks could not be grouped for the execution board.</div>';
    }
    board.innerHTML = boardMarkup;
    const total = sprintTasks.reduce((sum, task) => sum + points(task), 0);
    const remaining = sprintTasks.filter((task) => taskStatus(task) !== "done").reduce((sum, task) => sum + points(task), 0);
    const completed = total - remaining, capacity = Math.max(0, Number(sprintMetadata?.capacity) || 0);
    summary.innerHTML = [["Remaining",remaining+" pts",total?Math.round(remaining/total*100)+"% of committed effort":"No estimates available"],["Completed",completed+" pts",sprintTasks.filter((task)=>taskStatus(task)==="done").length+" of "+sprintTasks.length+" tasks"],["Capacity",capacity?capacity+" pts":"Not set",capacity&&total>capacity?(total-capacity)+" pts over capacity":"Configured sprint capacity"]].map(([label,value,note])=>'<div class="execution-summary-item"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong><small>'+escapeHtml(note)+'</small></div>').join("");
    if (appState.charts.sprintBurndown) {
      appState.charts.sprintBurndown.destroy();
      appState.charts.sprintBurndown = null;
    }
    const day = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value||"")) ? new Date(value+"T12:00:00") : null;
    const start = day(sprintMetadata?.startDate), end = day(sprintMetadata?.endDate);
    if (!start || !end || end < start) { chart.innerHTML='<div class="execution-chart-empty">Add valid sprint start and end dates to calculate the planned trajectory.</div>'; return; }
    const dates = getDateRange(start, end);
    const labels = dates.map((date) => `${date.getDate()}/${date.getMonth() + 1}`);
    const ideal = labels.map((_, index) => labels.length === 1 ? 0 : Number((total - (total * index) / (labels.length - 1)).toFixed(2)));
    const snapshots = (appState.sprintSnapshots?.[sprintMetadata?.id] || []).filter((item) => item.date >= sprintMetadata.startDate && item.date <= sprintMetadata.endDate);
    const snapshotByDate = new Map(snapshots.map((item) => [String(item.date || ""), Math.max(0, Number(item.remainingPoints) || 0)]));
    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const hasHistory = snapshots.length > 0;
    const actualSeries = hasHistory
      ? dates.map((date) => {
          const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
          if (snapshotByDate.has(iso)) return snapshotByDate.get(iso);
          if (iso === todayIso) return remaining;
          return null;
        })
      : labels.map(() => remaining);
    if (typeof window.Chart === "undefined") {
      chart.innerHTML = '<div class="execution-chart-empty">Burndown chart is unavailable because the chart library did not load.</div>';
      return;
    }
    chart.innerHTML = '<canvas aria-label="Sprint burndown chart"></canvas>';
    appState.charts.sprintBurndown = new window.Chart(chart.querySelector("canvas"), {
      type: "line",
      data: { labels, datasets: [
        { label: "Ideal Remaining", data: ideal, borderColor: "#8aa2bf", borderDash: [6, 4], tension: 0.2 },
        { label: hasHistory ? "Actual Remaining" : "Current Remaining (snapshot)", data: actualSeries, borderColor: "#0f5bd8", backgroundColor: "rgba(15, 91, 216, 0.08)", fill: false, spanGaps: true, tension: 0.15 }
      ]},
      options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, title: { display: true, text: "Story Points" } } } }
    });
    if (els.sprintBurndownNote) els.sprintBurndownNote.textContent = hasHistory
      ? `${snapshots.length} daily snapshot(s) are plotted; the chart also shows the current filtered remaining effort.`
      : "Current filtered remaining effort is shown until daily snapshots are available.";
    try { loadSprintSnapshots(sprintMetadata?.id); }
    catch (error) { console.error("Could not start loading sprint history", error); }
  }

  function renderSprintPlanning() {
    if (!els.planningSprintSelect || !els.planningSprintStats) return;
    const previous = appState.planningSprintInitialized ? els.planningSprintSelect.value : "";
    const sprintNames = [...new Set([...appState.sprints.map((s) => String(s.name || "").trim()), ...appState.allTasks.map((task) => String(task.raw?.sprint ?? task.raw?.Sprint ?? "").trim())].filter(Boolean))].sort((a, b) => a.localeCompare(b));
    els.planningSprintSelect.replaceChildren(new Option("All sprint work", "all"));
    sprintNames.forEach((name) => els.planningSprintSelect.add(new Option(name, name)));
    const activeSprintName = String(getActiveSprintMeta()?.sprint || "").trim();
    els.planningSprintSelect.value = sprintNames.includes(previous) || previous === "all"
      ? previous
      : (sprintNames.includes(activeSprintName) ? activeSprintName : "all");
    if (sprintNames.includes(activeSprintName)) appState.planningSprintInitialized = true;

    const selected = els.planningSprintSelect.value;
    const projectTasks = (appState.filteredTasks || []).filter((task) => !task.archived);
    const sprintOf = (task) => String(task.raw?.sprint ?? task.raw?.Sprint ?? "").trim();
    const sprintTasks = projectTasks.filter((task) => sprintOf(task) && (selected === "all" || sprintOf(task) === selected));
    const backlog = projectTasks.filter((task) => !sprintOf(task) || (selected !== "all" && sprintOf(task) !== selected));
    const done = sprintTasks.filter((task) => task.statusKey === "done").length;
    const points = (list) => list.reduce((sum, task) => sum + (Number(task.raw?.storyPoints ?? task.raw?.points ?? task.raw?.estimate ?? task.storyPoints) || 0), 0);
    const sprintMetadata = appState.sprints.find((s) => s.name === selected);
    const capacity = selected !== "all" && sprintMetadata ? (Number(sprintMetadata.capacity) || 0)
      : Number(sprintTasks.find((task) => Number(task.raw?.sprintCapacity ?? task.raw?.capacity ?? task.raw?.Capacity) > 0)?.raw?.sprintCapacity
        ?? sprintTasks.find((task) => Number(task.raw?.sprintCapacity ?? task.raw?.capacity ?? task.raw?.Capacity) > 0)?.raw?.capacity
        ?? sprintTasks.find((task) => Number(task.raw?.Capacity) > 0)?.raw?.Capacity ?? 0);
    els.planningSprintStats.innerHTML = [
      ["Committed tasks", sprintTasks.length, selected === "all" ? "Across named sprints" : selected],
      ["Story points", points(sprintTasks), "Based on available task estimates"],
      ["Completed", done, sprintTasks.length ? Math.round(done / sprintTasks.length * 100) + "% of committed tasks" : "No sprint tasks yet"],
      ["Capacity", capacity || "Not set", capacity ? (points(sprintTasks) > capacity ? "Over capacity by " + (points(sprintTasks) - capacity) + " points" : Math.max(0, capacity - points(sprintTasks)) + " points remaining") : "Capacity data is not configured"],
      ["Sprint dates", sprintMetadata ? (formatDisplayDate(sprintMetadata.startDate) + " → " + formatDisplayDate(sprintMetadata.endDate)) : "Not set", sprintMetadata ? (String(sprintMetadata.status || "PLANNED").replaceAll("_", " ") + (sprintMetadata.goal ? " · " + sprintMetadata.goal : "")) : "Create sprint metadata below"]
    ].map(([label, value, note], index) => index === 4
      ? '<button id="sprintDatesMetric" class="planning-metric planning-dates-metric" type="button" aria-label="Open sprint dates calendar"><span>' + escapeHtml(label) + '</span><strong>' + escapeHtml(String(value)) + '</strong><small>' + escapeHtml(note) + '</small><em>View calendar</em></button>'
      : '<article class="planning-metric"><span>' + escapeHtml(label) + '</span><strong>' + escapeHtml(String(value)) + '</strong><small>' + escapeHtml(note) + '</small></article>').join("");

    const canEdit = planningCanEdit();
    const card = (task) => {
      const currentSprint = sprintOf(task);
      const options = ['<option value="">Backlog</option>', ...sprintNames.map((name) =>
        '<option value="' + escapeHtml(name) + '"' + (name === currentSprint ? " selected" : "") + '>' + escapeHtml(name) + '</option>')].join("");
      return '<article class="planning-task-card"><div class="planning-task-card-top"><span class="planning-task-id">' + escapeHtml(task.code || "Legacy") + '</span><span class="planning-status">' + escapeHtml(task.statusLabel || task.status || "To Do") + '</span></div><h4>' + escapeHtml(task.task || task.title || "Untitled task") + '</h4><div class="planning-task-meta"><span>' + escapeHtml(task.assignee || "Unassigned") + '</span><span>' + escapeHtml(task.story || task.userStory || "No linked story") + '</span><span>' + escapeHtml(formatPointsLabel(Number(task.raw?.storyPoints ?? task.raw?.points ?? task.raw?.estimate ?? task.storyPoints) || 0)) + '</span></div><label class="planning-assignment"><span>Sprint assignment</span><select data-task-sprint="' + escapeHtml(task.id) + '"' + (canEdit ? "" : " disabled") + ' aria-label="Sprint assignment for ' + escapeHtml(task.task || task.title || task.id) + '">' + options + '</select></label></article>';
    };
    els.planningBacklogCount.textContent = String(backlog.length);
    els.planningSprintCount.textContent = String(sprintTasks.length);
    els.planningBacklogList.innerHTML = backlog.length ? backlog.map(card).join("") : '<div class="planning-empty">No backlog tasks for the current filters.</div>';
    els.planningSprintList.innerHTML = sprintTasks.length ? sprintTasks.map(card).join("") : '<div class="planning-empty">No tasks assigned to ' + escapeHtml(selected === "all" ? "a sprint" : selected) + ' yet.</div>';
    renderSprintExecution(selected, sprintTasks, sprintMetadata, canEdit);

    const risks = [];
    const unassigned = sprintTasks.filter((task) => !String(task.raw?.assigneeUid || task.raw?.assignee || task.raw?.Assignee || "").trim()).length;
    const undated = sprintTasks.filter((task) => !task.raw?.dueDate && !task.raw?.endDate && !task.raw?.["End Date"]).length;
    if (capacity && points(sprintTasks) > capacity) risks.push(["Capacity exceeded", (points(sprintTasks) - capacity) + " story points above the configured capacity."]);
    if (unassigned) risks.push(["Unassigned work", unassigned + " sprint task(s) have no identifiable assignee."]);
    if (undated) risks.push(["Missing target dates", undated + " sprint task(s) have no due/end date."]);
    if (!canEdit) risks.push(["Read-only access", "You can review sprint assignments, but only project owners and editors can change them."]);
    els.planningRiskPanel.innerHTML = risks.length ? risks.map(([title, body]) => '<div class="planning-risk"><span aria-hidden="true">!</span><div><strong>' + escapeHtml(title) + '</strong>' + escapeHtml(body) + '</div></div>').join("") : '<div class="planning-risk is-clear"><span aria-hidden="true">✓</span><div><strong>No obvious planning warnings</strong>Based on the fields currently available in task records.</div></div>';
  }

  async function updateSprintAssignment(taskId, sprintName) {
    if (!planningCanEdit()) {
      window.alert("Your project role does not allow sprint planning changes.");
      renderSprintPlanning();
      return;
    }
    const task = appState.allTasks.find((item) => item.id === taskId);
    if (!task) {
      window.alert("This task is no longer available. Refresh and try again.");
      return;
    }
    const nextSprint = String(sprintName || "").trim();
    const matches = appState.sprints.filter((item) => item.name === nextSprint);
    const selectedSprint = matches.length === 1 ? matches[0] : null;
    const patch = { sprintId: selectedSprint?.id || "", sprint: selectedSprint?.name || "", updatedAt: serverTimestamp() };
    const controls = [...document.querySelectorAll('[data-task-sprint="' + CSS.escape(taskId) + '"]')];
    controls.forEach((control) => { control.disabled = true; });
    try {
      await updateDoc(taskReference(taskId), patch);
      task.raw = { ...task.raw, ...patch };
      refreshNormalizedTasksFromCatalog();
      applyFiltersAndRender();
      renderSprintPlanning();
    } catch (error) {
      console.error("Could not update sprint assignment", error);
      window.alert("Could not save the sprint assignment. Check your project permissions and try again.");
      renderSprintPlanning();
    } finally {
      controls.forEach((control) => { control.disabled = false; });
    }
  }

  function renderProfile() {
    if (!appState.user) return;
    const project = appState.projects.find((item) => item.id === appState.activeProjectId);
    const parts = (appState.user.displayName || "").trim().split(/\s+/).filter(Boolean);
    const displayName = appState.user.displayName || appState.user.email || "Account";
    els.profileFirstName.textContent = parts[0] || "Not set";
    els.profileLastName.textContent = parts.slice(1).join(" ") || "Not set";
    els.profileDisplayName.textContent = displayName;
    els.profileAvatarInitials.textContent = ((parts[0]?.[0] || appState.user.email?.[0] || "A") + (parts[1]?.[0] || "")).toUpperCase();
    els.profileEmail.textContent = appState.user.email || "No email available";
    els.profileUid.textContent = appState.user.uid;
    els.profileProject.textContent = project?.name || "Default Project";
    const projectIdCard = document.getElementById("profileProjectId");
    if (projectIdCard) projectIdCard.textContent = appState.activeProjectId || "default";
    els.profileRole.textContent = project?.role ? project.role[0].toUpperCase() + project.role.slice(1) : "Shared member";
    els.profileFirstNameInput.value = parts[0] || "";
    els.profileLastNameInput.value = parts.slice(1).join(" ");
    renderProfileAccess();
  }

  function renderProfileAccess() {
    els.profileAccessList.innerHTML = "";
    const projects = [
      { id: "default", name: "Default Project", role: "shared member" },
      ...appState.projects
    ];
    projects.forEach((project) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "profile-access-row";
      row.textContent = `${project.name} — ${project.role}`;
      row.addEventListener("click", () => {
        els.projectSelect.value = project.id;
        onProjectChange({ target: els.projectSelect });
        setActiveView("board");
      });
      els.profileAccessList.appendChild(row);
    });
  }

  async function saveProfile(event) {
    event.preventDefault();
    const firstName = els.profileFirstNameInput.value.trim();
    const lastName = els.profileLastNameInput.value.trim();
    if (!firstName) {
      els.profileError.textContent = "Enter your first name.";
      return;
    }
    els.saveProfileBtn.disabled = true;
    els.saveProfileBtn.textContent = "Saving...";
    els.profileError.textContent = "";
    try {
      const profile = await updatePlannerProfile(firstName, lastName);
      appState.user.displayName = profile.displayName;
      els.currentUserName.textContent = profile.displayName;
      updateAccountAvatar(profile.displayName);
      renderProfile();
      els.profileError.textContent = "Profile saved.";
    } catch (error) {
      console.error("Could not save profile", error);
      els.profileError.textContent = "Could not save your profile. Please try again.";
    } finally {
      els.saveProfileBtn.disabled = false;
      els.saveProfileBtn.textContent = "Save Profile";
    }
  }

  function formatDisplayDate(value) {
    if (!value) return "—";
    let date = null;
    if (value instanceof Date) {
      date = value;
    } else if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
      date = new Date(`${value.trim()}T12:00:00`);
    } else if (typeof value?.toDate === "function") {
      date = value.toDate();
    } else {
      date = new Date(value);
    }
    if (!date || Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  function formatDate(date) {
    return formatDisplayDate(date);
  }

  function formatPointsLabel(value) {
    const num = Math.max(0, Number(value) || 0);
    const formatted = Number.isInteger(num) ? String(num) : num.toFixed(1).replace(/\.0$/, "");
    return `${formatted} ${num === 1 ? "pt" : "pts"}`;
  }

  function updateAccountAvatar(name) {
    const initials = String(name || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
    els.accountMenuBtn.textContent = initials || "U";
  }

  function toggleAccountMenu() {
    const opening = els.accountMenu.classList.contains("is-hidden");
    els.accountMenu.classList.toggle("is-hidden", !opening);
    els.accountMenuBtn.setAttribute("aria-expanded", String(opening));
  }

  function closeAccountMenu() {
    els.accountMenu.classList.add("is-hidden");
    els.accountMenuBtn.setAttribute("aria-expanded", "false");
  }

  function showToast(message, type = "info") {
    const container = document.getElementById("toastContainer");
    if (!container || !message) return;
    const toast = document.createElement("div");
    toast.className = `toast-item toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("is-leaving");
      setTimeout(() => toast.remove(), 220);
    }, 3200);
  }

  function formatRichText(value) {
    const escaped = escapeHtml(String(value || ""));
    return escaped
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\n/g, "<br>");
  }

  function openCommandPalette() {
    const modal = document.getElementById("commandPaletteModal");
    const input = document.getElementById("commandPaletteInput");
    if (!modal || !input) return;
    modal.classList.add("is-open");
    modal.setAttribute("aria-hidden", "false");
    input.value = "";
    renderCommandPaletteResults("");
    setTimeout(() => input.focus(), 20);
  }

  function closeCommandPalette() {
    const modal = document.getElementById("commandPaletteModal");
    if (!modal) return;
    modal.classList.remove("is-open");
    modal.setAttribute("aria-hidden", "true");
  }

  function renderCommandPaletteResults(rawQuery) {
    const container = document.getElementById("commandPaletteResults");
    if (!container) return;
    const q = String(rawQuery || "").trim().toLowerCase();
    const views = [
      { label: "Overview", hint: "View", action: () => setActiveView("dashboard") },
      { label: "Board", hint: "View", action: () => setActiveView("board") },
      { label: "Work Items", hint: "View", action: () => setActiveView("list") },
      { label: "User Stories", hint: "View", action: () => setActiveView("stories") },
      { label: "Sprint Planning", hint: "View", action: () => setActiveView("sprintPlanning") },
      { label: "Program Increments (PIs)", hint: "View", action: () => setActiveView("pis") },
      { label: "Features", hint: "View", action: () => setActiveView("features") },
      { label: "Reports", hint: "View", action: () => setActiveView("insights") },
      { label: "New Task", hint: "Action", action: () => openTaskEditor(null) },
      { label: "Clear All Filters", hint: "Action", action: () => resetFilters() }
    ];
    const matchedViews = views.filter((item) => !q || item.label.toLowerCase().includes(q));
    const matchedTasks = appState.allTasks
      .filter((t) => !t.archived && (!q || t.task.toLowerCase().includes(q) || String(t.code || "").toLowerCase().includes(q) || String(t.assignee || "").toLowerCase().includes(q)))
      .slice(0, 8);
    const items = [
      ...matchedTasks.map((t) => ({
        title: t.task,
        meta: `${t.code || "Task"} · ${t.statusLabel} · ${t.assignee}`,
        badge: "Task",
        run: () => openTaskModal(t)
      })),
      ...matchedViews.slice(0, 6).map((v) => ({
        title: v.label,
        meta: v.hint,
        badge: v.hint,
        run: v.action
      }))
    ];
    if (!items.length) {
      container.innerHTML = '<p class="command-palette-empty">No matching tasks, views, or actions.</p>';
      return;
    }
    container.innerHTML = items.map((item, idx) => `
      <button type="button" class="command-result-item" data-cmd-idx="${idx}" role="option">
        <div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.meta)}</small></div>
        <span class="command-result-badge">${escapeHtml(item.badge)}</span>
      </button>
    `).join("");
    container.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chosen = items[Number(btn.dataset.cmdIdx)];
        closeCommandPalette();
        chosen?.run();
      });
    });
  }

  function taskAttachmentCollection(taskId) {
    return collection(taskReference(taskId), "attachments");
  }

  function formatFileSize(bytes) {
    const size = Number(bytes) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  function openTaskModal(task) {
    appState.viewedTaskId = task.id;
    const formattedDueDate = task.dueDate ? formatDisplayDate(task.dueDate) : "—";
    const formattedStartDate = task.startDate ? formatDisplayDate(task.startDate) : "—";
    const canEdit = planningCanEdit() || (appState.activeProjectId === "default" && task.raw.createdBy === appState.user?.uid);

    els.modalTitle.textContent = task.task;
    const modalSubtitle = els.modal.querySelector(".task-detail-header p");
    if (modalSubtitle) {
      modalSubtitle.textContent = task.code ? `${task.code} · Task details` : "Task details";
    }
    els.modalBody.innerHTML = `
      <section class="task-detail-grid" aria-label="Task information">
        ${modalRow("PI", task.pi)}
        ${modalRow("Sprint", task.sprint)}
        ${modalRow("Feature", task.feature)}
        ${modalRow("User story", task.story)}
        <article class="task-detail-field"><span>Assignee</span>${canEdit ? `<select id="inlineAssigneeSelect" class="inline-detail-select" aria-label="Change assignee"><option value="">Unassigned</option></select>` : `<strong>${escapeHtml(task.assignee)}</strong>`}</article>
        <article class="task-detail-field"><span>Priority</span>${canEdit ? `<select id="inlinePrioritySelect" class="inline-detail-select" aria-label="Change priority"><option value="">No Priority</option><option value="High">High</option><option value="Medium">Medium</option><option value="Low">Low</option></select>` : `<strong>${escapeHtml(task.priorityText)}</strong>`}</article>
        ${modalRow("Story points", formatPointsLabel(task.storyPoints))}
        ${modalRow("Schedule", `${formattedStartDate} → ${formattedDueDate}`)}
      </section>
      <section class="task-detail-description"><h3>User story description</h3><p>${formatRichText(task.raw.userStoryDescription || "No user story description added.")}</p></section>
      <section class="task-detail-description"><h3>Task description</h3><p>${formatRichText(task.description || "No description added.")}</p></section>
      <section class="task-attachments" aria-label="File attachments">
        <div class="attachments-heading">
          <div><h3>Attachments (Google Drive)</h3><p>Uploaded to the shared <a href="${GOOGLE_DRIVE_UPLOAD_FOLDER_URL}" target="_blank" rel="noopener noreferrer">Google Drive folder</a> with inline preview</p></div>
          ${canEdit ? `<div class="attachments-actions"><button type="button" id="attachDriveLinkBtn" class="secondary-action attach-link-btn">Paste Drive link</button><label class="attach-file-btn">+ Upload to Drive<input id="taskAttachmentInput" type="file" hidden></label></div>` : ""}
        </div>
        <p id="taskAttachmentError" class="form-error" role="alert"></p>
        <div id="taskAttachmentsList" class="attachments-list"><p class="task-updates-loading">Loading attachments…</p></div>
      </section>
      ${renderTaskBreakdown(task)}
      ${renderAcceptanceCriteria(task)}
      ${renderStoryLifecycle(task)}
    `;
    els.taskUpdatesPanel.innerHTML = renderTaskUpdates(task);

    if (canEdit) {
      bindInlineTaskDetailControls(task);
      document.getElementById("taskAttachmentInput")?.addEventListener("change", (event) => {
        const file = event.target.files?.[0];
        if (file) uploadTaskAttachment(task, file);
        event.target.value = "";
      });
      document.getElementById("attachDriveLinkBtn")?.addEventListener("click", () => attachGoogleDriveLink(task));
    }
    loadTaskAttachmentsForViewedTask(task);
    bindTaskBreakdownActions(task);
    bindAcceptanceCriteriaActions(task);
    bindStoryLifecycleActions(task);
    bindTaskUpdateActions(task);
    loadTaskUpdatesForViewedTask(task);
    els.modal.classList.add("is-open");
    els.modal.setAttribute("aria-hidden", "false");
    const detailLayout = els.modal.querySelector(".task-detail-layout");
    if (detailLayout) detailLayout.scrollTop = 0;
    els.modalBody.scrollTop = 0;
    els.taskStatusSelect.value = task.statusKey;
    const isDefault = appState.activeProjectId === "default";
    const isCreator = task.raw.createdBy === appState.user.uid;
    els.editTaskBtn.classList.toggle("is-hidden", isDefault && !isCreator);
    els.deleteTaskBtn.classList.toggle("is-hidden", isDefault && !isCreator);
  }

  async function bindInlineTaskDetailControls(task) {
    const prioritySelect = document.getElementById("inlinePrioritySelect");
    const assigneeSelect = document.getElementById("inlineAssigneeSelect");
    if (prioritySelect) {
      prioritySelect.value = task.raw.priority || "";
      prioritySelect.addEventListener("change", async () => {
        const nextPriority = prioritySelect.value;
        try {
          await updateDoc(taskReference(task.id), { priority: nextPriority, updatedAt: serverTimestamp() });
          await logTaskActivity(task, `Changed priority: ${task.priorityText} → ${nextPriority || "No Priority"}`);
          showToast(`Priority updated to ${nextPriority || "No Priority"}`, "success");
        } catch (err) {
          console.error("Could not update priority", err);
          showToast("Could not update priority.", "error");
        }
      });
    }
    if (assigneeSelect) {
      try {
        const members = await fetchAssignableMembers();
        members.forEach((m) => {
          const opt = document.createElement("option");
          opt.value = m.uid;
          opt.textContent = m.uid === appState.user?.uid ? `${m.displayName} (you)` : m.displayName;
          opt.dataset.displayName = m.displayName;
          assigneeSelect.appendChild(opt);
        });
        assigneeSelect.value = task.raw.assigneeUid || "";
      } catch (_) {}
      assigneeSelect.addEventListener("change", async () => {
        const uid = assigneeSelect.value;
        const opt = assigneeSelect.options[assigneeSelect.selectedIndex];
        const name = uid ? String(opt?.dataset.displayName || opt?.textContent || "").replace(/ \(you\)$/, "").trim() : "";
        try {
          await updateDoc(taskReference(task.id), { assigneeUid: uid, assignee: name, updatedAt: serverTimestamp() });
          await logTaskActivity(task, `Changed assignee: ${task.assignee || "Unassigned"} → ${name || "Unassigned"}`);
          showToast(`Assigned to ${name || "Unassigned"}`, "success");
        } catch (err) {
          console.error("Could not update assignee", err);
          showToast("Could not update assignee.", "error");
        }
      });
    }
  }

  function loadTaskAttachmentsForViewedTask(task) {
    if (appState.unsubscribeViewedTaskAttachments) appState.unsubscribeViewedTaskAttachments();
    const q = query(
      taskAttachmentCollection(task.id),
      where("projectId", "==", appState.activeProjectId),
      orderBy("createdAt", "desc"),
      limit(30)
    );
    appState.unsubscribeViewedTaskAttachments = onSnapshot(q, (snapshot) => {
      const items = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderTaskAttachmentsList(task, items);
    }, (err) => {
      console.error("Could not load attachments", err);
      renderTaskAttachmentsList(task, [], "Attachments unavailable (deploy rules/indexes).");
    });
  }

  const GOOGLE_DRIVE_UPLOAD_FOLDER_ID = "1kFvnZNAvSYEY9jBALUG5MMKnADovl3Wu";
  const GOOGLE_DRIVE_UPLOAD_FOLDER_URL = `https://drive.google.com/drive/folders/${GOOGLE_DRIVE_UPLOAD_FOLDER_ID}`;
  // Folder ID for files attached inside the "Post update" section (leave empty until configured).
  const GOOGLE_DRIVE_UPDATES_FOLDER_ID = "";

  let cachedDriveAccessToken = "";
  let cachedDriveTokenExpiresAt = 0;

  async function getGoogleDriveAccessToken() {
    if (cachedDriveAccessToken && Date.now() < cachedDriveTokenExpiresAt - 60000) {
      return cachedDriveAccessToken;
    }
    const provider = new GoogleAuthProvider();
    provider.addScope("https://www.googleapis.com/auth/drive");
    const currentUser = auth.currentUser;
    const result = currentUser
      ? await reauthenticateWithPopup(currentUser, provider)
      : await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken || "";
    if (!token) throw new Error("Google Drive access token was not returned.");
    cachedDriveAccessToken = token;
    cachedDriveTokenExpiresAt = Date.now() + 50 * 60 * 1000;
    return token;
  }

  function extractDriveFileId(url) {
    const str = String(url || "").trim();
    const patterns = [
      /\/file\/d\/([a-zA-Z0-9_-]+)/,
      /\/document\/d\/([a-zA-Z0-9_-]+)/,
      /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/,
      /\/presentation\/d\/([a-zA-Z0-9_-]+)/,
      /[?&]id=([a-zA-Z0-9_-]+)/
    ];
    for (const pattern of patterns) {
      const match = str.match(pattern);
      if (match?.[1]) return match[1];
    }
    return "";
  }

  function closeAttachmentPreview() {
    const modal = document.getElementById("attachmentPreviewModal");
    const body = document.getElementById("attachmentPreviewBody");
    if (body) body.innerHTML = "";
    if (!modal) return;
    modal.classList.remove("is-open");
    modal.setAttribute("aria-hidden", "true");
  }

  function openAttachmentPreview(item) {
    const modal = document.getElementById("attachmentPreviewModal");
    const title = document.getElementById("attachmentPreviewTitle");
    const meta = document.getElementById("attachmentPreviewMeta");
    const openLink = document.getElementById("attachmentPreviewOpenLink");
    const body = document.getElementById("attachmentPreviewBody");
    if (!modal || !body) return;
    if (title) title.textContent = item.fileName || "Attachment Preview";
    if (meta) meta.textContent = `${item.size ? formatFileSize(item.size) + " · " : ""}Uploaded by ${item.uploadedByName || "Member"}`;
    if (openLink) openLink.href = item.downloadUrl || item.previewUrl || "#";
    const fileId = item.driveFileId || extractDriveFileId(item.downloadUrl);
    const previewSrc = item.previewUrl || (fileId ? `https://drive.google.com/file/d/${fileId}/preview` : item.downloadUrl);
    const isImage = String(item.contentType || "").startsWith("image/") && fileId;
    body.innerHTML = isImage
      ? `<img class="attachment-preview-img" src="https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w1600" alt="${escapeHtml(item.fileName)}" onerror="this.outerHTML='<iframe class=\\'attachment-preview-frame\\' src=\\'${escapeHtml(previewSrc)}\\' allow=\\'autoplay\\'></iframe>'">`
      : `<iframe class="attachment-preview-frame" src="${escapeHtml(previewSrc)}" allow="autoplay" title="${escapeHtml(item.fileName || "Attachment preview")}"></iframe>`;
    modal.classList.add("is-open");
    modal.setAttribute("aria-hidden", "false");
  }

  function renderTaskAttachmentsList(task, items, errorMessage = "") {
    const container = document.getElementById("taskAttachmentsList");
    if (!container) return;
    if (errorMessage) {
      container.innerHTML = `<p class="task-updates-empty">${escapeHtml(errorMessage)}</p>`;
      return;
    }
    if (!items.length) {
      container.innerHTML = '<p class="task-updates-empty">No files attached yet.</p>';
      return;
    }
    const canDelete = planningCanEdit() || (appState.activeProjectId === "default" && task.raw.createdBy === appState.user?.uid);
    container.innerHTML = items.map((item, idx) => `
      <div class="attachment-row">
        <button type="button" class="attachment-link attachment-preview-trigger" data-preview-idx="${idx}">
          <strong>${escapeHtml(item.fileName)}</strong>
          <small>${item.size ? escapeHtml(formatFileSize(item.size)) + " · " : "Google Drive · "}${escapeHtml(item.uploadedByName || "Member")}</small>
        </button>
        <div class="attachment-row-actions">
          <button type="button" class="attachment-preview-btn" data-preview-idx="${idx}">Preview</button>
          <a class="attachment-open-btn" href="${escapeHtml(item.downloadUrl)}" target="_blank" rel="noopener noreferrer" title="Open in Google Drive">↗</a>
          ${canDelete ? `<button type="button" class="attachment-delete-btn" data-delete-attachment="${escapeHtml(item.id)}" data-drive-file-id="${escapeHtml(item.driveFileId || "")}" data-file-name="${escapeHtml(item.fileName)}" aria-label="Remove ${escapeHtml(item.fileName)}">×</button>` : ""}
        </div>
      </div>
    `).join("");
    container.querySelectorAll("[data-preview-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = items[Number(btn.dataset.previewIdx)];
        if (item) openAttachmentPreview(item);
      });
    });
    container.querySelectorAll("[data-delete-attachment]").forEach((btn) => {
      btn.addEventListener("click", () => deleteTaskAttachment(task, btn.dataset.deleteAttachment, btn.dataset.driveFileId, btn.dataset.fileName));
    });
  }

  async function attachGoogleDriveLink(task) {
    const errEl = document.getElementById("taskAttachmentError");
    if (errEl) errEl.textContent = "";
    if (!appState.user?.uid) return;
    const rawUrl = window.prompt("Paste a Google Drive, Docs, Sheets, or Slides link:");
    if (!rawUrl || !rawUrl.trim()) return;
    const url = rawUrl.trim();
    const driveFileId = extractDriveFileId(url);
    if (!driveFileId) {
      if (errEl) errEl.textContent = "Please paste a valid Google Drive or Google Docs URL.";
      return;
    }
    const namePrompt = window.prompt("Display name for this attachment:", "Google Drive File");
    const fileName = String(namePrompt || "Google Drive File").trim().slice(0, 200) || "Google Drive File";
    const previewUrl = `https://drive.google.com/file/d/${driveFileId}/preview`;
    const uploaderName = String(appState.user.displayName || appState.user.email || "Signed-in user").slice(0, 160);
    try {
      await addDoc(taskAttachmentCollection(task.id), {
        taskId: task.id,
        projectId: appState.activeProjectId,
        fileName,
        contentType: "application/vnd.google-apps.file",
        size: 0,
        driveFileId,
        previewUrl,
        downloadUrl: url,
        source: "gdrive-link",
        uploadedBy: appState.user.uid,
        uploadedByName: uploaderName,
        createdAt: serverTimestamp()
      });
      await logTaskActivity(task, `Attached Drive link: ${fileName}`);
      showToast(`Attached ${fileName}`, "success");
    } catch (err) {
      console.error("Attach Drive link failed", err);
      if (errEl) errEl.textContent = "Could not save attachment link.";
    }
  }

  function getGoogleDriveUploadErrorMessage(err) {
    const errMsg = String(err?.message || "");
    if (errMsg === "FILE_TOO_LARGE") return "File must be 50 MB or smaller.";
    if (errMsg.includes("403")) {
      return "Enable Google Drive API or grant Drive permission for the target folder, or use 'Paste Drive link'.";
    }
    if (errMsg.includes("404")) {
      return "Target Google Drive folder not found or not shared with your Google account.";
    }
    return "Could not upload to Google Drive. Check popup/Drive permission or use 'Paste Drive link'.";
  }

  async function uploadFileToGoogleDrive(file, { folderId = GOOGLE_DRIVE_UPLOAD_FOLDER_ID, namePrefix = "" } = {}) {
    if (file.size > 50 * 1024 * 1024) {
      throw new Error("FILE_TOO_LARGE");
    }
    const token = await getGoogleDriveAccessToken();
    const metadata = {
      name: namePrefix ? `${namePrefix}_${file.name}` : file.name,
      ...(folderId ? { parents: [folderId] } : {})
    };
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
    form.append("file", file);
    const uploadRes = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,webViewLink", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form
    });
    if (!uploadRes.ok) {
      const errText = await uploadRes.text();
      throw new Error(`Drive upload failed (${uploadRes.status}): ${errText}`);
    }
    const uploaded = await uploadRes.json();
    // Share with anyone who has link so project teammates can preview inside Arcflow
    try {
      await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(uploaded.id)}/permissions?supportsAllDrives=true`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ role: "reader", type: "anyone" })
      });
    } catch (_) {}
    const driveFileId = uploaded.id;
    return {
      fileName: String(file.name || "file").slice(0, 200),
      contentType: String(file.type || uploaded.mimeType || "application/octet-stream").slice(0, 120),
      size: file.size,
      driveFileId,
      previewUrl: `https://drive.google.com/file/d/${driveFileId}/preview`,
      downloadUrl: uploaded.webViewLink || `https://drive.google.com/file/d/${driveFileId}/view`
    };
  }

  async function uploadTaskAttachment(task, file) {
    const errEl = document.getElementById("taskAttachmentError");
    if (errEl) errEl.textContent = "";
    if (!appState.user?.uid) return;
    if (file.size > 50 * 1024 * 1024) {
      if (errEl) errEl.textContent = "File must be 50 MB or smaller.";
      return;
    }
    showToast(`Uploading ${file.name} to Google Drive…`, "info");
    try {
      const uploaded = await uploadFileToGoogleDrive(file, {
        folderId: GOOGLE_DRIVE_UPLOAD_FOLDER_ID,
        namePrefix: task.code || task.id
      });
      const uploaderName = String(appState.user.displayName || appState.user.email || "Signed-in user").slice(0, 160);
      await addDoc(taskAttachmentCollection(task.id), {
        taskId: task.id,
        projectId: appState.activeProjectId,
        fileName: uploaded.fileName,
        contentType: uploaded.contentType,
        size: uploaded.size,
        driveFileId: uploaded.driveFileId,
        previewUrl: uploaded.previewUrl,
        downloadUrl: uploaded.downloadUrl,
        source: "gdrive",
        uploadedBy: appState.user.uid,
        uploadedByName: uploaderName,
        createdAt: serverTimestamp()
      });
      await logTaskActivity(task, `Attached file to Google Drive: ${file.name}`);
      showToast(`Uploaded ${file.name} to Google Drive`, "success");
    } catch (err) {
      console.error("Google Drive upload failed", err);
      const msg = getGoogleDriveUploadErrorMessage(err);
      if (errEl) errEl.textContent = msg;
      showToast(msg, "error");
    }
  }

  async function deleteTaskAttachment(task, attachmentId, driveFileId, fileName) {
    try {
      await deleteDoc(doc(taskAttachmentCollection(task.id), attachmentId));
      if (driveFileId && cachedDriveAccessToken) {
        try {
          await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?supportsAllDrives=true`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${cachedDriveAccessToken}` }
          });
        } catch (_) {}
      }
      await logTaskActivity(task, `Removed attachment: ${fileName}`);
      showToast(`Removed ${fileName}`, "info");
    } catch (err) {
      console.error("Could not remove attachment", err);
      showToast("Could not remove attachment.", "error");
    }
  }

  async function logTaskActivity(task, summaryText) {
    const currentUser = appState.user;
    if (!currentUser?.uid || !task?.id || !summaryText) return;
    if (!canPostTaskUpdates()) return;
    const safeTaskName = String(task.task || "Task").trim().slice(0, 160) || "Task";
    const safeAuthorName = String(currentUser.displayName || currentUser.email || "Signed-in user").trim().slice(0, 160) || "Signed-in user";
    const body = `[Activity] ${String(summaryText).trim()}`.slice(0, 2000);
    try {
      const ref = await addDoc(taskUpdateCollection(task.id), {
        taskId: task.id,
        projectId: appState.activeProjectId,
        taskName: safeTaskName,
        body,
        authorUid: currentUser.uid,
        authorName: safeAuthorName,
        createdAt: serverTimestamp()
      });
      mergeTaskUpdatesIntoDashboard([{
        id: ref.id,
        taskId: task.id,
        projectId: appState.activeProjectId,
        taskName: safeTaskName,
        body,
        authorUid: currentUser.uid,
        authorName: safeAuthorName,
        createdAt: new Date()
      }]);
    } catch (err) {
      console.warn("Could not log activity", err);
    }
  }

  function renderTaskUpdates(task) {
    const canPost = canPostTaskUpdates();
    return `
      <section class="task-updates" aria-label="Task updates and discussion">
        <div class="task-updates-heading">
          <div><h3>Updates & activity</h3><p>Discussion notes and automatic change history.</p></div>
          <div class="updates-filter-tabs" role="tablist" aria-label="Filter updates">
            <button type="button" class="updates-filter-tab ${appState.updatesFilterMode === "all" ? "is-active" : ""}" data-updates-filter="all">All</button>
            <button type="button" class="updates-filter-tab ${appState.updatesFilterMode === "comments" ? "is-active" : ""}" data-updates-filter="comments">Comments</button>
            <button type="button" class="updates-filter-tab ${appState.updatesFilterMode === "activity" ? "is-active" : ""}" data-updates-filter="activity">Activity</button>
          </div>
        </div>
        ${canPost ? `<form id="taskUpdateForm" class="task-update-form">
          <label for="taskUpdateBody">Add an update</label>
          <textarea id="taskUpdateBody" name="body" rows="3" maxlength="2000" placeholder="Share progress, a decision, blocker, or discussion note"></textarea>
          <div id="taskUpdatePendingAttachments" class="update-pending-attachments" aria-live="polite"></div>
          <div class="task-update-actions">
            <label class="attach-file-btn update-attach-btn">+ Attach file<input id="taskUpdateAttachmentInput" type="file" hidden></label>
            <button type="submit">Post update</button>
          </div>
          <p id="taskUpdateError" class="form-error" role="alert"></p>
        </form>` : '<p class="task-updates-readonly">Your project role can view this work log but cannot post updates.</p>'}
        <div id="taskUpdatesList" class="task-updates-list" aria-live="polite"><p class="task-updates-loading">Loading updates…</p></div>
      </section>`;
  }

  let latestViewedUpdates = [];
  let pendingUpdateAttachments = [];

  function renderPendingUpdateAttachments() {
    const container = document.getElementById("taskUpdatePendingAttachments");
    if (!container) return;
    if (!pendingUpdateAttachments.length) {
      container.innerHTML = "";
      return;
    }
    container.innerHTML = pendingUpdateAttachments.map((att, idx) => `
      <span class="update-attachment-chip">
        <button type="button" class="update-attachment-chip-preview" data-preview-pending-attachment="${idx}" title="Preview ${escapeHtml(att.fileName)}">${escapeHtml(att.fileName)}</button>
        <button type="button" class="update-attachment-chip-remove" data-remove-update-attachment="${idx}" aria-label="Remove ${escapeHtml(att.fileName)}">×</button>
      </span>
    `).join("");
    container.querySelectorAll("[data-preview-pending-attachment]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const att = pendingUpdateAttachments[Number(btn.dataset.previewPendingAttachment)];
        if (att) {
          openAttachmentPreview({
            ...att,
            uploadedByName: appState.user?.displayName || appState.user?.email || "You"
          });
        }
      });
    });
    container.querySelectorAll("[data-remove-update-attachment]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.removeUpdateAttachment);
        if (!Number.isNaN(idx)) {
          pendingUpdateAttachments.splice(idx, 1);
          renderPendingUpdateAttachments();
        }
      });
    });
  }

  function bindTaskUpdateActions(task) {
    pendingUpdateAttachments = [];
    renderPendingUpdateAttachments();
    const form = document.getElementById("taskUpdateForm");
    const attachInput = document.getElementById("taskUpdateAttachmentInput");
    attachInput?.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || !form) return;
      const error = document.getElementById("taskUpdateError");
      const attachLabel = form.querySelector(".update-attach-btn");
      if (error) error.textContent = "";
      form.dataset.uploadingAttachment = "true";
      attachLabel?.classList.add("is-uploading");
      showToast(`Uploading ${file.name} to Google Drive…`, "info");
      try {
        const uploaded = await uploadFileToGoogleDrive(file, {
          folderId: GOOGLE_DRIVE_UPDATES_FOLDER_ID,
          namePrefix: task.code || task.id
        });
        pendingUpdateAttachments.push(uploaded);
        renderPendingUpdateAttachments();
        showToast(`Attached ${uploaded.fileName}`, "success");
      } catch (err) {
        console.error("Update attachment upload failed", err);
        const msg = getGoogleDriveUploadErrorMessage(err);
        if (error) error.textContent = msg;
        showToast(msg, "error");
      } finally {
        delete form.dataset.uploadingAttachment;
        attachLabel?.classList.remove("is-uploading");
      }
    });
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      await postTaskUpdate(task, form);
    });
    document.querySelectorAll("[data-updates-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        appState.updatesFilterMode = btn.dataset.updatesFilter || "all";
        document.querySelectorAll("[data-updates-filter]").forEach((b) => b.classList.toggle("is-active", b === btn));
        renderTaskUpdatesList(latestViewedUpdates);
      });
    });
  }

  function loadTaskUpdatesForViewedTask(task) {
    if (appState.unsubscribeViewedTaskUpdates) appState.unsubscribeViewedTaskUpdates();
    latestViewedUpdates = [];
    const updatesQuery = query(
      taskUpdateCollection(task.id),
      where("projectId", "==", appState.activeProjectId),
      orderBy("createdAt", "desc"),
      limit(50)
    );
    appState.unsubscribeViewedTaskUpdates = onSnapshot(updatesQuery, (snapshot) => {
      const updates = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
      latestViewedUpdates = updates;
      mergeTaskUpdatesIntoDashboard(updates);
      renderTaskUpdatesList(updates);
    }, (error) => {
      console.error("Could not load task updates", error);
      renderTaskUpdatesList([], "Task updates are unavailable right now.");
    });
  }

  function mergeTaskUpdatesIntoDashboard(updates) {
    if (!updates.length) return;
    const byId = new Map(appState.taskUpdates.map((update) => [update.id, update]));
    updates.forEach((update) => byId.set(update.id, update));
    appState.taskUpdates = [...byId.values()]
      .filter((update) => update.projectId === appState.activeProjectId)
      .sort((a, b) => updateTimestamp(b.createdAt) - updateTimestamp(a.createdAt))
      .slice(0, 50);
    renderDashboardUpdates();
  }

  function parseTaskUpdateAttachments(body) {
    const attachments = [];
    const textLines = [];
    String(body || "").split(/\r?\n/).forEach((line) => {
      const match = line.match(/^Attachment \((.+?)\): (https?:\/\/[^\s]+)$/);
      if (match) {
        const fileName = match[1];
        const downloadUrl = match[2];
        const driveFileId = extractDriveFileId(downloadUrl);
        const isImgExt = /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(fileName);
        attachments.push({
          fileName,
          downloadUrl,
          driveFileId,
          contentType: isImgExt ? "image/*" : ""
        });
      } else {
        textLines.push(line);
      }
    });
    return {
      textBody: textLines.join("\n").trim(),
      attachments
    };
  }

  function renderTaskUpdatesList(updates, errorMessage = "") {
    const container = document.getElementById("taskUpdatesList");
    if (!container) return;
    const mode = appState.updatesFilterMode || "all";
    const filtered = updates.filter((u) => {
      const isActivity = String(u.body || "").startsWith("[Activity] ");
      if (mode === "activity") return isActivity;
      if (mode === "comments") return !isActivity;
      return true;
    });
    if (errorMessage || !filtered.length) {
      container.innerHTML = `<p class="task-updates-empty">${escapeHtml(errorMessage || "No updates yet. Add the first work note above.")}</p>`;
      return;
    }
    const previewItems = [];
    container.innerHTML = filtered.map((update) => {
      const rawBody = String(update.body || "");
      const isActivity = rawBody.startsWith("[Activity] ");
      const displayBody = isActivity ? rawBody.slice("[Activity] ".length) : rawBody;
      const parsed = isActivity ? { textBody: displayBody, attachments: [] } : parseTaskUpdateAttachments(displayBody);
      const attachmentsHtml = parsed.attachments.length
        ? `<div class="update-posted-attachments">${parsed.attachments.map((att) => {
            const previewIdx = previewItems.push({ ...att, uploadedByName: update.authorName || "Member" }) - 1;
            return `
              <div class="update-posted-attachment">
                <button type="button" class="update-posted-attachment-name" data-preview-update-idx="${previewIdx}">${escapeHtml(att.fileName)}</button>
                <div class="update-posted-attachment-actions">
                  <button type="button" class="attachment-preview-btn" data-preview-update-idx="${previewIdx}">Preview</button>
                  <a class="attachment-open-btn" href="${escapeHtml(att.downloadUrl)}" target="_blank" rel="noopener noreferrer" title="Open in Google Drive">↗</a>
                </div>
              </div>`;
          }).join("")}</div>`
        : "";
      return `
      <article class="task-update-item ${isActivity ? "is-activity-entry" : ""}">
        <span class="task-update-avatar">${isActivity ? "⚡" : escapeHtml(initialsFor(update.authorName || "User"))}</span>
        <div><header><strong>${escapeHtml(update.authorName || "Unknown user")}</strong>${isActivity ? '<span class="activity-pill">Activity</span>' : ""}<time>${escapeHtml(formatUpdateTime(update.createdAt))}</time></header>${parsed.textBody ? `<p>${isActivity ? escapeHtml(parsed.textBody) : formatRichText(parsed.textBody)}</p>` : ""}${attachmentsHtml}</div>
      </article>`;
    }).join("");
    container.querySelectorAll("[data-preview-update-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = previewItems[Number(btn.dataset.previewUpdateIdx)];
        if (item) openAttachmentPreview(item);
      });
    });
  }

  async function postTaskUpdate(task, form) {
    if (form.dataset.posting === "true") return;
    const rawBody = String(new FormData(form).get("body") || "").trim();
    const error = document.getElementById("taskUpdateError");
    const button = form.querySelector("button[type=submit]");
    const currentUser = appState.user;
    if (!currentUser?.uid) {
      if (error) error.textContent = "Your session has expired. Please sign in again.";
      return;
    }
    if (form.dataset.uploadingAttachment === "true") {
      if (error) error.textContent = "Please wait for the file upload to finish.";
      return;
    }
    if (!rawBody && !pendingUpdateAttachments.length) {
      if (error) error.textContent = "Write an update or attach a file before posting.";
      return;
    }
    const attachmentLines = pendingUpdateAttachments.map((att) => `Attachment (${att.fileName}): ${att.downloadUrl}`);
    const body = [rawBody, ...attachmentLines].filter(Boolean).join("\n\n");
    if (body.length > 2000) {
      if (error) error.textContent = "Update and attachment links must be 2000 characters or fewer.";
      return;
    }
    if (!canPostTaskUpdates()) {
      if (error) error.textContent = "Your project role cannot post task updates.";
      return;
    }
    const safeTaskName = String(task.task || "Task").trim().slice(0, 160) || "Task";
    const safeAuthorName = String(currentUser.displayName || currentUser.email || "Signed-in user").trim().slice(0, 160) || "Signed-in user";
    if (error) error.textContent = "";
    form.dataset.posting = "true";
    button.disabled = true;
    button.textContent = "Posting…";
    try {
      const updateRef = await addDoc(taskUpdateCollection(task.id), {
        taskId: task.id,
        projectId: appState.activeProjectId,
        taskName: safeTaskName,
        body,
        authorUid: currentUser.uid,
        authorName: safeAuthorName,
        createdAt: serverTimestamp()
      });
      mergeTaskUpdatesIntoDashboard([{
        id: updateRef.id,
        taskId: task.id,
        projectId: appState.activeProjectId,
        taskName: safeTaskName,
        body,
        authorUid: currentUser.uid,
        authorName: safeAuthorName,
        createdAt: new Date()
      }]);
      pendingUpdateAttachments = [];
      renderPendingUpdateAttachments();
      form.reset();
    } catch (postError) {
      console.error("Could not post task update", postError);
      if (error) {
        error.textContent = postError?.code === "permission-denied"
          ? "You do not have permission to post updates in this project."
          : "Could not post the update. Check your connection and try again.";
      }
    } finally {
      delete form.dataset.posting;
      button.disabled = false;
      button.textContent = "Post update";
    }
  }

  function renderTaskBreakdown(task) {
    const subtasks = Array.isArray(task.raw.subtasks) ? task.raw.subtasks : [];
    const dependencies = Array.isArray(task.raw.dependencies) ? task.raw.dependencies : [];
    const candidates = appState.allTasks.filter((item) => item.id !== task.id && !item.archived);
    const completed = subtasks.filter((item) => item && item.done).length;
    return `
      <section class="task-breakdown">
        <div class="breakdown-heading"><div><h3>Subtasks & checklist</h3><p>${completed} of ${subtasks.length} complete</p></div></div>
        <div class="subtask-list">${subtasks.length ? subtasks.map((item, index) => `
          <label class="subtask-item"><input type="checkbox" data-subtask-index="${index}" ${item.done ? "checked" : ""}><span class="${item.done ? "is-complete" : ""}">${escapeHtml(item.title || "Untitled subtask")}</span><button type="button" data-remove-subtask="${index}" aria-label="Remove subtask">×</button></label>`).join("") : '<p class="breakdown-empty">No subtasks yet. Add a checklist item below.</p>'}</div>
        <form id="addSubtaskForm" class="breakdown-add-form"><input name="subtaskTitle" maxlength="160" required placeholder="Add a checklist item"><button type="submit">Add</button></form>
      </section>
      <section class="task-breakdown">
        <div class="breakdown-heading"><div><h3>Dependencies</h3><p>Work that must be completed first</p></div></div>
        <div class="dependency-list">${dependencies.map((id) => {
          const dependency = appState.allTasks.find((item) => item.id === id);
          return dependency ? `<div class="dependency-item"><span class="dependency-status ${dependency.statusKey}"></span><span><b>${escapeHtml(dependency.task)}</b><small>${escapeHtml(dependency.statusLabel)}</small></span><button type="button" data-remove-dependency="${escapeHtml(id)}">Remove</button></div>` : "";
        }).join("") || '<p class="breakdown-empty">No dependencies linked.</p>'}</div>
        <form id="addDependencyForm" class="breakdown-add-form"><div class="dependency-picker"><input id="dependencySearchInput" type="search" placeholder="Search prerequisite tasks" autocomplete="off" aria-label="Search prerequisite tasks"><select name="dependencyId" required><option value="">Select a prerequisite task</option>${candidates.filter((item) => !dependencies.includes(item.id)).map((item) => `<option value="${escapeHtml(item.id)}" data-dependency-search="${escapeHtml(`${item.task} ${item.statusLabel}`.toLowerCase())}">${escapeHtml(item.task)} — ${escapeHtml(item.statusLabel)}</option>`).join("")}</select></div><button type="submit">Link task</button></form>
      </section>`;
  }

  function bindTaskBreakdownActions(task) {
    const subtaskForm = document.getElementById("addSubtaskForm");
    subtaskForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = String(new FormData(subtaskForm).get("subtaskTitle") || "").trim();
      if (!title) return;
      const items = [...(task.raw.subtasks || []), { title, done: false }];
      await saveTaskBreakdown(task, { subtasks: items });
    });
    els.modalBody.querySelectorAll("[data-subtask-index]").forEach((input) => input.addEventListener("change", async () => {
      const items = [...(task.raw.subtasks || [])];
      const index = Number(input.dataset.subtaskIndex);
      if (!items[index]) return;
      items[index] = { ...items[index], done: input.checked };
      await saveTaskBreakdown(task, { subtasks: items });
    }));
    els.modalBody.querySelectorAll("[data-remove-subtask]").forEach((button) => button.addEventListener("click", async () => {
      const items = [...(task.raw.subtasks || [])];
      items.splice(Number(button.dataset.removeSubtask), 1);
      await saveTaskBreakdown(task, { subtasks: items });
    }));
    const dependencyForm = document.getElementById("addDependencyForm");
    const dependencySearch = document.getElementById("dependencySearchInput");
    dependencySearch?.addEventListener("input", () => {
      const search = dependencySearch.value.trim().toLowerCase();
      dependencyForm?.querySelectorAll("option[data-dependency-search]").forEach((option) => {
        option.hidden = Boolean(search) && !option.dataset.dependencySearch.includes(search);
      });
    });
    dependencyForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const dependencyId = String(new FormData(dependencyForm).get("dependencyId") || "");
      const dependencies = [...(task.raw.dependencies || [])];
      if (!dependencyId || dependencies.includes(dependencyId)) return;
      if (wouldCreateDependencyCycle(task.id, dependencyId, appState.allTasks, [...dependencies, dependencyId])) {
        window.alert("This link would create a dependency cycle. Choose a different prerequisite.");
        return;
      }
      await saveTaskBreakdown(task, { dependencies: [...dependencies, dependencyId] });
    });
    els.modalBody.querySelectorAll("[data-remove-dependency]").forEach((button) => button.addEventListener("click", async () => {
      const dependencies = (task.raw.dependencies || []).filter((id) => id !== button.dataset.removeDependency);
      await saveTaskBreakdown(task, { dependencies });
    }));
  }

  async function saveTaskBreakdown(task, patch) {
    const validationError = validateTaskBreakdownPatch(task, patch, appState.allTasks);
    if (validationError) {
      window.alert(validationError);
      return;
    }
    try {
      await updateDoc(taskReference(task.id), { ...patch, updatedAt: serverTimestamp() });
      task.raw = { ...task.raw, ...patch };
      openTaskModal(appState.allTasks.find((item) => item.id === task.id) || task);
    } catch (error) {
      console.error("Could not update task breakdown", error);
      window.alert("Could not save this change. Check your project permissions and try again.");
    }
  }

  function renderAcceptanceCriteria(task) {
    const criteria = Array.isArray(task.raw.acceptanceCriteria) ? task.raw.acceptanceCriteria : [];
    const completed = criteria.filter((item) => item && item.done).length;
    return `
      <section class="task-breakdown acceptance-criteria">
        <div class="breakdown-heading"><div><h3>Acceptance criteria</h3><p>${completed} of ${criteria.length} satisfied</p></div></div>
        <div class="subtask-list">${criteria.length ? criteria.map((item, index) => `
          <label class="subtask-item"><input type="checkbox" data-criteria-index="${index}" ${item.done ? "checked" : ""}><span class="${item.done ? "is-complete" : ""}">${escapeHtml(item.title || "Acceptance criterion")}</span><button type="button" data-remove-criteria="${index}" aria-label="Remove acceptance criterion">×</button></label>`).join("") : '<p class="breakdown-empty">Add clear conditions that must be met for this work to be accepted.</p>'}</div>
        <form id="addCriteriaForm" class="breakdown-add-form"><input name="criteriaTitle" maxlength="240" required placeholder="e.g. User can save the form successfully"><button type="submit">Add criterion</button></form>
      </section>`;
  }

  function bindAcceptanceCriteriaActions(task) {
    const form = document.getElementById("addCriteriaForm");
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = String(new FormData(form).get("criteriaTitle") || "").trim();
      if (!title) return;
      await saveTaskBreakdown(task, { acceptanceCriteria: [...(task.raw.acceptanceCriteria || []), { title, done: false }] });
    });
    els.modalBody.querySelectorAll("[data-criteria-index]").forEach((input) => input.addEventListener("change", async () => {
      const items = [...(task.raw.acceptanceCriteria || [])];
      const index = Number(input.dataset.criteriaIndex);
      if (!items[index]) return;
      items[index] = { ...items[index], done: input.checked };
      await saveTaskBreakdown(task, { acceptanceCriteria: items });
    }));
    els.modalBody.querySelectorAll("[data-remove-criteria]").forEach((button) => button.addEventListener("click", async () => {
      const items = [...(task.raw.acceptanceCriteria || [])];
      items.splice(Number(button.dataset.removeCriteria), 1);
      await saveTaskBreakdown(task, { acceptanceCriteria: items });
    }));
  }

  const STORY_LIFECYCLE_STATES = ["Draft", "Ready", "In Progress", "In Review", "Accepted"];

  function linkedUserStory(task) {
    const storyId = String(task?.raw?.userStoryId || "").trim();
    return storyId ? appState.userStories.find((story) => story.id === storyId) || null : null;
  }

  function renderStoryLifecycle(task) {
    const story = linkedUserStory(task);
    const legacyStoryTitle = String(task.raw.userStory || task.story || "").trim();
    const hasLegacyStory = Boolean(legacyStoryTitle && legacyStoryTitle !== "-");
    if (!story && !hasLegacyStory && !String(task.raw.userStoryId || "").trim()) return "";
    const taskState = String(task.raw.userStoryStatus || "");
    const state = STORY_LIFECYCLE_STATES.includes(story?.lifecycle)
      ? story.lifecycle
      : (STORY_LIFECYCLE_STATES.includes(taskState) ? taskState : "Draft");
    const hasUnresolvedStoryLink = Boolean(String(task.raw.userStoryId || "").trim() && !story);
    const note = story
      ? "Changing this status updates the linked User Story. Task copies are not independently changed."
      : (hasUnresolvedStoryLink
        ? "The linked User Story is unavailable, so its lifecycle cannot be changed here."
        : "This is a legacy task-only story. Changing this status updates matching legacy tasks by title.");
    return `
      <section class="task-breakdown story-lifecycle">
        <div class="breakdown-heading"><div><h3>User Story lifecycle</h3><p>Track the delivery state of the story linked to this task.</p></div></div>
        <label class="story-lifecycle-control" for="userStoryStatusSelect"><span>Story status</span>
          <select id="userStoryStatusSelect"${hasUnresolvedStoryLink ? " disabled" : ""}>${STORY_LIFECYCLE_STATES.map((value) => `<option value="${value}" ${value === state ? "selected" : ""}>${value}</option>`).join("")}</select>
        </label>
        <p class="story-lifecycle-note">${note}</p>
      </section>`;
  }

  function bindStoryLifecycleActions(task) {
    const select = document.getElementById("userStoryStatusSelect");
    select?.addEventListener("change", async () => {
      const nextState = select.value;
      if (!STORY_LIFECYCLE_STATES.includes(nextState)) return;
      select.disabled = true;
      const story = linkedUserStory(task);
      if (story) {
        try {
          await updateDoc(userStoryReference(story.id), {
            lifecycle: nextState,
            updatedAt: serverTimestamp()
          });
          story.lifecycle = nextState;
          openTaskModal(appState.allTasks.find((item) => item.id === task.id) || task);
        } catch (error) {
          console.error("Could not update User Story lifecycle", error);
          window.alert("Could not save the User Story lifecycle. Check project permissions and try again.");
          select.disabled = false;
        }
        return;
      }
      const storyTitle = String(task.raw.userStory || task.story || "").trim();
      const storyId = String(task.raw.userStoryId || "");
      if (storyId) {
        select.disabled = true;
        return;
      }
      const linkedTasks = storyTitle && storyTitle !== "-"
        ? appState.allTasks.filter((item) => String(item.raw.userStory || item.story || "").trim() === storyTitle)
        : [task];
      if (linkedTasks.length > 500) {
        window.alert("This story is linked to more than 500 tasks. Status was not changed; split the update into smaller groups.");
        select.disabled = false;
        return;
      }
      try {
        const batch = writeBatch(db);
        linkedTasks.forEach((item) => {
          batch.update(taskReference(item.id), {
            userStoryStatus: nextState,
            updatedAt: serverTimestamp()
          });
        });
        await batch.commit();
        linkedTasks.forEach((item) => {
          item.raw = { ...item.raw, userStoryStatus: nextState };
        });
        openTaskModal(appState.allTasks.find((item) => item.id === task.id) || task);
      } catch (error) {
        console.error("Could not update linked User Story statuses", error);
        window.alert("Could not save the User Story status for every linked task. Check project permissions and try again.");
        select.disabled = false;
      }
    });
  }

  function modalRow(label, value) {
    return `<div class="modal-row"><b>${escapeHtml(label)}</b><span>${escapeHtml(value || "—")}</span></div>`;
  }

  function copyViewedTask() {
    const task = appState.allTasks.find((item) => item.id === appState.viewedTaskId);
    if (!task) return;
    openTaskEditor({ ...task, id: null, raw: { ...task.raw, task: `Copy of ${task.task}` } });
    document.getElementById("taskEditorTitle").textContent = "Copy Task";
    els.saveTaskBtn.textContent = "Create Copy";
  }

  function closeModal() {
    if (appState.unsubscribeViewedTaskUpdates) {
      appState.unsubscribeViewedTaskUpdates();
      appState.unsubscribeViewedTaskUpdates = null;
    }
    els.modal.classList.remove("is-open");
    els.modal.setAttribute("aria-hidden", "true");
    appState.viewedTaskId = null;
  }

  function openTaskEditor(task = null) {
    const editingTask = task && typeof task === "object" && typeof task.id === "string" && task.id ? task : null;
    appState.editingTaskId = editingTask?.id || null;
    els.taskEditorForm.reset();
    delete els.taskUserStoryInput.dataset.storyId;
    if (editingTask) {
      els.taskUserStoryInput.dataset.storyId = String(editingTask.raw.userStoryId || "");
      const fields = {
        task: editingTask.raw.task || editingTask.task,
        userStory: editingTask.raw.userStoryId || (editingTask.raw.userStory ? `legacy:${editingTask.raw.userStory}` : ""),
        userStoryDescription: editingTask.raw.userStoryDescription || "",
        pi: editingTask.raw.piId || appState.programIncrements.find((pi) => pi.name === editingTask.raw.pi)?.id || "",
        sprint: editingTask.raw.sprintId || (() => { const matches = appState.sprints.filter((item) => item.name === String(editingTask.raw.sprint || "").trim()); return matches.length === 1 ? matches[0].id : (editingTask.raw.sprint ? "legacy:" + editingTask.raw.sprint : ""); })(),
        feature: editingTask.raw.featureId || appState.features.find((feature) => feature.name === editingTask.raw.feature)?.id || "",
        assigneeUid: editingTask.raw.assigneeUid || "",
        storyPoints: editingTask.raw.storyPoints ?? 0,
        priority: editingTask.raw.priority || "",
        startDate: editingTask.raw.startDate || "",
        endDate: editingTask.raw.endDate || "",
        description: editingTask.raw.description || ""
      };
      Object.entries(fields).forEach(([name, value]) => {
        const control = els.taskEditorForm.elements.namedItem(name);
        if (control) control.value = value;
      });
      document.getElementById("taskEditorTitle").textContent = "Edit Task";
      els.saveTaskBtn.textContent = "Save Changes";
      closeModal();
    } else {
      document.getElementById("taskEditorTitle").textContent = "New Task";
      els.saveTaskBtn.textContent = "Create Task";
    }
    refreshPlanningSelectors();
    if (editingTask) {
      const pi = appState.programIncrements.find((item) => item.id === (editingTask.raw.piId || "") || item.name === editingTask.raw.pi);
      const feature = appState.features.find((item) => item.id === (editingTask.raw.featureId || "") || item.name === editingTask.raw.feature);
      els.taskPIInput.value = pi?.id || "";
      onPlanningPIChange(els.taskPIInput, els.taskFeatureInput);
      els.taskFeatureInput.value = feature?.id || "";
      onTaskStoryChange();
    }
    const canEdit = planningCanEdit();
    els.saveTaskBtn.disabled = !canEdit;
    els.taskEditorError.textContent = canEdit ? "" : "Your project role has read-only access and cannot create or edit tasks.";
    populateTaskAssignees(editingTask).catch((error) => {
      console.error("Could not load task assignees", error);
      els.taskEditorError.textContent = "Could not load assignees. Check project membership permissions.";
    });
    els.taskEditorModal.classList.add("is-open");
    els.taskEditorModal.setAttribute("aria-hidden", "false");
    els.newTaskName.focus();
  }

  async function populateFeatureOwners(feature = null) {
    const select = els.featureOwnerInput;
    if (!select) return;
    const previousUid = feature?.ownerUid || "";
    const legacyName = feature?.owner || "";
    select.innerHTML = '<option value="">Unassigned</option>';
    const members = await fetchAssignableMembers();
    members.forEach((member) => {
      const option = document.createElement("option");
      option.value = member.uid;
      option.textContent = member.uid === appState.user.uid ? `${member.displayName} (you)` : member.displayName;
      option.dataset.displayName = member.displayName;
      select.appendChild(option);
    });
    if (previousUid && !members.some((member) => member.uid === previousUid)) {
      const option = document.createElement("option");
      option.value = previousUid;
      option.textContent = legacyName || "Previously assigned member";
      option.dataset.displayName = legacyName;
      select.appendChild(option);
    } else if (!previousUid && legacyName) {
      const matches = members.filter((member) => member.displayName.trim().toLocaleLowerCase() === legacyName.trim().toLocaleLowerCase());
      if (matches.length === 1) select.value = matches[0].uid;
      else {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = matches.length > 1 ? `${legacyName} (duplicate name — select a member)` : `${legacyName} (legacy owner — not mapped)`;
        option.dataset.displayName = legacyName;
        option.selected = true;
        select.appendChild(option);
      }
    } else {
      select.value = previousUid;
    }
  }

  async function populateStoryOwners(story = null) {
    const select = els.storyOwnerInput;
    if (!select) return;
    const previousUid = story?.ownerUid || "";
    const legacyName = story?.owner || "";
    select.innerHTML = '<option value="">Unassigned</option>';
    const members = await fetchAssignableMembers();
    members.forEach((member) => {
      const option = document.createElement("option");
      option.value = member.uid;
      option.textContent = member.uid === appState.user.uid ? `${member.displayName} (you)` : member.displayName;
      option.dataset.displayName = member.displayName;
      select.appendChild(option);
    });
    if (previousUid && !members.some((member) => member.uid === previousUid)) {
      const option = document.createElement("option");
      option.value = previousUid;
      option.textContent = legacyName || "Previously assigned member";
      option.dataset.displayName = legacyName;
      select.appendChild(option);
    } else if (!previousUid && legacyName) {
      const matches = members.filter((member) => member.displayName.trim().toLocaleLowerCase() === legacyName.trim().toLocaleLowerCase());
      if (matches.length === 1) select.value = matches[0].uid;
      else {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = matches.length > 1 ? `${legacyName} (duplicate name — select a member)` : `${legacyName} (legacy owner — not mapped)`;
        option.dataset.displayName = legacyName;
        option.selected = true;
        select.appendChild(option);
      }
    } else select.value = previousUid;
  }

  async function fetchAssignableMembers() {
    let members = [];
    if (appState.activeProjectId === "default") {
      // Ensure the signed-in user has a directory entry so they can at least assign work to themselves.
      // Firestore rules only allow each user to write their own directory record.
      if (appState.user?.uid) {
        const displayName = String(appState.user.displayName || appState.user.email || "").trim();
        if (displayName) {
          await setDoc(doc(db, "plannerDirectory", appState.user.uid), {
            uid: appState.user.uid,
            displayName,
            updatedAt: serverTimestamp()
          }, { merge: true });
        }
      }
      const snapshot = await getDocs(query(collection(db, "plannerDirectory"), orderBy("displayName")));
      members = snapshot.docs.map((item) => item.data()).filter((user) => user.uid && user.displayName);
    } else {
      const snapshot = await getDocs(collection(db, "plannerProjects", appState.activeProjectId, "members"));
      // Older membership documents may omit uid even though their document ID is the user's UID.
      // Normalize them here so valid project members are available to owner/assignee dropdowns.
      members = snapshot.docs.map((item) => {
        const member = item.data() || {};
        return {
          ...member,
          uid: String(member.uid || item.id || "").trim(),
          displayName: String(member.displayName || "").trim()
        };
      }).filter((member) => member.uid && member.displayName);
    }
    // Always return a predictable array of assignable identities.
    const uniqueMembers = [...new Map((Array.isArray(members) ? members : [])
      .filter((member) => member && member.uid && member.displayName)
      .map((member) => [member.uid, member])).values()]
      .sort((a, b) => String(a.displayName).localeCompare(String(b.displayName)));
    appState.memberDirectory = uniqueMembers;
    return uniqueMembers;
  }

  async function populateTaskAssignees(task = null) {
    const select = els.taskEditorForm.elements.namedItem("assigneeUid");
    if (!select) return;
    const previousUid = task?.raw?.assigneeUid || "";
    const legacyName = task?.raw?.assignee || "";
    select.innerHTML = '<option value="">Unassigned</option>';
    const uniqueMembers = await fetchAssignableMembers();
    uniqueMembers.forEach((member) => {
      const option = document.createElement("option");
      option.value = member.uid;
      option.textContent = member.uid === appState.user.uid ? `${member.displayName} (you)` : member.displayName;
      option.dataset.displayName = member.displayName;
      select.appendChild(option);
    });
    // Older tasks stored only a display name. Keep that assignment visible until
    // a real directory identity is selected, rather than silently unassigning it.
    if (legacyName && !previousUid) {
      const matchingMembers = uniqueMembers.filter((member) => member.displayName.trim().toLocaleLowerCase() === legacyName.trim().toLocaleLowerCase());
      if (matchingMembers.length === 1) {
        select.value = matchingMembers[0].uid;
      } else {
        const legacy = document.createElement("option");
        legacy.value = `__legacy__:${legacyName}`;
        legacy.textContent = matchingMembers.length > 1
          ? `${legacyName} (duplicate name — reselect a member)`
          : `${legacyName} (legacy assignment — reselect a member to link)`;
        select.appendChild(legacy);
        select.value = legacy.value;
      }
    } else {
      select.value = previousUid;
    }
    if (previousUid && !uniqueMembers.some((member) => member.uid === previousUid)) {
      const missing = document.createElement("option");
      missing.value = previousUid;
      missing.textContent = `${legacyName || "Former member"} (no longer in this project)`;
      missing.dataset.displayName = legacyName;
      select.appendChild(missing);
      select.value = previousUid;
    }
  }

  function closeTaskEditor() {
    els.taskEditorModal.classList.remove("is-open");
    els.taskEditorModal.setAttribute("aria-hidden", "true");
  }

  async function createTask(event) {
    event.preventDefault();
    const currentUser = appState.user;
    if (!currentUser?.uid) {
      els.taskEditorError.textContent = "Your session has expired. Please sign in again.";
      return;
    }
    if (!planningCanEdit()) {
      els.taskEditorError.textContent = "Your project role does not allow creating or editing tasks.";
      return;
    }
    const form = new FormData(els.taskEditorForm);
    const task = String(form.get("task") || "").trim();
    if (!task) {
      els.taskEditorError.textContent = "Enter a task name.";
      return;
    }
    if (task.length > 160) {
      els.taskEditorError.textContent = "Task name must be 160 characters or fewer.";
      return;
    }

    const storyPoints = Number(form.get("storyPoints") || 0);
    if (!Number.isFinite(storyPoints) || storyPoints < 0) {
      els.taskEditorError.textContent = "Story points must be zero or greater.";
      return;
    }

    els.saveTaskBtn.disabled = true;
    els.saveTaskBtn.textContent = appState.editingTaskId ? "Saving..." : "Creating...";
    els.taskEditorError.textContent = "";
    try {
      const selectedStoryOption = els.taskUserStoryInput?.options[els.taskUserStoryInput.selectedIndex];
      const storySelection = String(form.get("userStory") || "").trim();
      const storyTitle = storySelection.startsWith("legacy:")
        ? storySelection.slice("legacy:".length).trim()
        : String(selectedStoryOption?.dataset.title || "").trim();
      const editingTask = appState.editingTaskId
        ? appState.allTasks.find((item) => item.id === appState.editingTaskId)
        : null;
      const selectedStoryId = storySelection && !storySelection.startsWith("legacy:") ? storySelection : "";
      const matchingStoryTasks = storyTitle && storyTitle !== "-"
        ? appState.allTasks.filter((item) => {
            const itemTitle = String(item.raw.userStory || item.story || "").trim();
            const itemStoryId = String(item.raw.userStoryId || "").trim();
            if (selectedStoryId) return itemStoryId === selectedStoryId;
            return itemTitle === storyTitle && !itemStoryId;
          })
        : [];
      const storyId = storyTitle && storyTitle !== "-"
        ? (selectedStoryId || editingTask?.raw.userStoryId || matchingStoryTasks.find((item) => item.raw.userStoryId)?.raw.userStoryId || doc(userStoryCollection()).id)
        : "";
      const linkedStory = appState.userStories.find((story) => story.id === selectedStoryId)
        || matchingStoryTasks.find((item) => item.raw.userStoryId || String(item.raw.userStory || "").trim() === storyTitle)?.raw;
      const mappedFeature = appState.features.find((item) => item.id === (linkedStory?.featureId || "") || item.name === linkedStory?.feature)
        || appState.features.find((item) => item.id === String(form.get("feature") || "").trim());
      const mappedPI = appState.programIncrements.find((item) => item.id === (linkedStory?.piId || "") || item.name === linkedStory?.pi)
        || appState.programIncrements.find((item) => item.id === String(form.get("pi") || "").trim());
      if (storyTitle && !mappedFeature) {
        els.taskEditorError.textContent = "Map this User Story to a Feature before linking a task to it.";
        els.taskFeatureInput?.focus();
        return;
      }
      const assigneeSelect = els.taskEditorForm.elements.namedItem("assigneeUid");
      const selectedAssigneeOption = assigneeSelect?.options[assigneeSelect.selectedIndex];
      const selectedAssigneeValue = String(form.get("assigneeUid") || "").trim();
      const assigneeUid = selectedAssigneeValue.startsWith("__legacy__:") ? "" : selectedAssigneeValue;
      const assigneeName = selectedAssigneeValue.startsWith("__legacy__:")
        ? String(editingTask?.raw.assignee || "").trim()
        : (assigneeUid ? String(selectedAssigneeOption?.dataset.displayName || selectedAssigneeOption?.textContent || "").replace(/ \(you\)$/, "").trim() : "");
      const resolvedFeatureId = mappedFeature?.id || String(form.get("feature") || "").trim();
      const resolvedFeature = mappedFeature || appState.features.find((item) => item.id === resolvedFeatureId);
      const resolvedPiId = resolvedFeature?.piId || mappedPI?.id || String(form.get("pi") || "").trim();
      const resolvedPi = appState.programIncrements.find((item) => item.id === resolvedPiId) || mappedPI;
      const taskData = {
        task,
        userStory: storyTitle,
        userStoryId: storyId,
        userStoryDescription: String(form.get("userStoryDescription") || "").trim(),
        piId: resolvedPiId,
        pi: resolvedPi?.name || String(editingTask?.raw.pi || ""),
        sprintId: (() => { const value = String(form.get("sprint") || "").trim(); return value && !value.startsWith("legacy:") ? value : (editingTask?.raw.sprintId || ""); })(),
        sprint: (() => { const value = String(form.get("sprint") || "").trim(); const selected = appState.sprints.find((item) => item.id === value); return selected ? selected.name : (value.startsWith("legacy:") ? value.slice(7) : ""); })(),
        featureId: resolvedFeatureId,
        feature: resolvedFeature?.name || String(editingTask?.raw.feature || ""),
        assignee: assigneeName,
        assigneeUid,
        storyPoints,
        priority: String(form.get("priority") || "").trim(),
        startDate: String(form.get("startDate") || ""),
        endDate: String(form.get("endDate") || ""),
        description: String(form.get("description") || "").trim(),
        subtasks: appState.editingTaskId ? (appState.allTasks.find((item) => item.id === appState.editingTaskId)?.raw.subtasks || []) : [],
        dependencies: appState.editingTaskId ? (appState.allTasks.find((item) => item.id === appState.editingTaskId)?.raw.dependencies || []) : [],
        updatedAt: serverTimestamp()
      };
      const shouldCreateStoryRecord = Boolean(storyTitle && storyId && !appState.userStories.some((story) => story.id === storyId));
      const storyRecordData = {
        title: storyTitle,
        description: taskData.userStoryDescription,
        acceptanceCriteria: [],
        piId: taskData.piId,
        pi: taskData.pi,
        featureId: taskData.featureId,
        feature: taskData.feature,
        startDate: taskData.startDate,
        endDate: taskData.endDate,
        lifecycle: "Draft",
        createdBy: currentUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        archived: false
      };
      if (appState.editingTaskId) {
        if (storyId && (matchingStoryTasks.some((item) => !item.raw.userStoryId) || shouldCreateStoryRecord)) {
          const batch = writeBatch(db);
          matchingStoryTasks.filter((item) => !item.raw.userStoryId && item.id !== appState.editingTaskId).forEach((item) => {
            batch.update(taskReference(item.id), { userStoryId: storyId, piId: taskData.piId, pi: taskData.pi, featureId: taskData.featureId, feature: taskData.feature, updatedAt: serverTimestamp() });
          });
          batch.update(taskReference(appState.editingTaskId), taskData);
          if (shouldCreateStoryRecord) { const storyCode = await allocateBusinessCode(userStoryCollection(), "story"); batch.set(userStoryReference(storyId), { ...storyRecordData, code: storyCode }); }
          await batch.commit();
        } else {
          await updateDoc(taskReference(appState.editingTaskId), taskData);
        }
        if (editingTask) {
          const changes = [];
          if ((editingTask.raw.assignee || "") !== (taskData.assignee || "")) changes.push(`Assignee: ${editingTask.raw.assignee || "Unassigned"} → ${taskData.assignee || "Unassigned"}`);
          if ((editingTask.raw.priority || "") !== (taskData.priority || "")) changes.push(`Priority: ${editingTask.raw.priority || "None"} → ${taskData.priority || "None"}`);
          if ((editingTask.raw.sprint || "") !== (taskData.sprint || "")) changes.push(`Sprint: ${editingTask.raw.sprint || "Backlog"} → ${taskData.sprint || "Backlog"}`);
          if (Number(editingTask.raw.storyPoints || 0) !== Number(taskData.storyPoints || 0)) changes.push(`Points: ${editingTask.raw.storyPoints || 0} → ${taskData.storyPoints || 0}`);
          if (changes.length) await logTaskActivity({ id: editingTask.id, task: taskData.task }, `Updated ${changes.join(", ")}`);
        }
        showToast(`Saved "${taskData.task}"`, "success");
      } else {
        const newTaskData = {
          ...taskData,
          status: "To Do",
          archived: false,
          createdBy: currentUser.uid,
          createdAt: serverTimestamp()
        };
        let createdTaskId = "";
        if (storyId && (matchingStoryTasks.some((item) => !item.raw.userStoryId) || shouldCreateStoryRecord)) {
          const batch = writeBatch(db);
          matchingStoryTasks.filter((item) => !item.raw.userStoryId).forEach((item) => {
            batch.update(taskReference(item.id), { userStoryId: storyId, piId: taskData.piId, pi: taskData.pi, featureId: taskData.featureId, feature: taskData.feature, updatedAt: serverTimestamp() });
          });
          const newTaskRef = doc(taskCollection());
          createdTaskId = newTaskRef.id;
          if (shouldCreateStoryRecord) { storyRecordData.code = await allocateBusinessCode(userStoryCollection(), "story"); batch.set(userStoryReference(storyId), storyRecordData); }
          const taskCode = await allocateBusinessCode(taskCollection(), "task");
          batch.set(newTaskRef, { ...newTaskData, code: taskCode });
          await batch.commit();
        } else {
          const created = await createRecordWithBusinessCode(taskCollection(), "task", newTaskData);
          createdTaskId = created?.id || "";
        }
        if (createdTaskId) await logTaskActivity({ id: createdTaskId, task: taskData.task }, "Created task (To Do)");
        showToast(`Created "${taskData.task}"`, "success");
      }
      closeTaskEditor();
    } catch (error) {
      console.error("Could not create task", error);
      els.taskEditorError.textContent = error?.code === "permission-denied"
        ? "You do not have permission to create or update tasks in this project."
        : "Could not create the task. Please try again.";
    } finally {
      els.saveTaskBtn.disabled = false;
      els.saveTaskBtn.textContent = appState.editingTaskId ? "Save Changes" : "Create Task";
    }
  }

  async function deleteViewedTask() {
    const task = appState.allTasks.find((item) => item.id === appState.viewedTaskId);
    if (!task || !window.confirm(`Delete “${task.task}”? This cannot be undone.`)) return;
    try {
      await deleteDoc(taskReference(task.id));
      closeModal();
    } catch (error) {
      console.error("Could not delete task", error);
      window.alert("Your access does not allow this task deletion.");
    }
  }

  function openProjectEditor(project = null) {
    appState.editingProjectId = project?.id || null;
    els.projectEditorForm.reset();
    if (project) {
      els.newProjectName.value = project.name || "";
      els.projectEditorForm.elements.namedItem("description").value = project.description || "";
      document.getElementById("projectEditorTitle").textContent = "Project Details";
      els.saveProjectBtn.textContent = "Save Project";
    } else {
      document.getElementById("projectEditorTitle").textContent = "New Project";
      els.saveProjectBtn.textContent = "Create Project";
    }
    els.projectEditorError.textContent = "";
    els.projectEditorModal.classList.add("is-open");
    els.projectEditorModal.setAttribute("aria-hidden", "false");
    els.newProjectName.focus();
  }

  function closeProjectEditor() {
    els.projectEditorModal.classList.remove("is-open");
    els.projectEditorModal.setAttribute("aria-hidden", "true");
  }

  async function createProject(event) {
    event.preventDefault();
    const form = new FormData(els.projectEditorForm);
    const name = String(form.get("name") || "").trim();
    if (!name) {
      els.projectEditorError.textContent = "Enter a project name.";
      return;
    }
    els.saveProjectBtn.disabled = true;
    els.saveProjectBtn.textContent = "Creating...";
    try {
      if (appState.editingProjectId) {
        await updateDoc(doc(db, "plannerProjects", appState.editingProjectId), {
          name,
          description: String(form.get("description") || "").trim(),
          archived: false,
          updatedAt: serverTimestamp()
        });
        closeProjectEditor();
        return;
      }
      const projectRef = doc(collection(db, "plannerProjects"));
      const batch = writeBatch(db);
      batch.set(projectRef, {
        name,
        description: String(form.get("description") || "").trim(),
        ownerId: appState.user.uid,
        archived: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      batch.set(doc(projectRef, "members", appState.user.uid), {
        uid: appState.user.uid,
        displayName: appState.user.displayName || appState.user.email || "Unnamed user",
        role: "owner",
        addedAt: serverTimestamp()
      });
      batch.set(doc(db, "plannerUserProjects", appState.user.uid, "projects", projectRef.id), {
        role: "owner",
        addedAt: serverTimestamp()
      });
      await batch.commit();
      appState.activeProjectId = projectRef.id;
      closeProjectEditor();
    } catch (error) {
      console.error("Could not create project", error);
      els.projectEditorError.textContent = "Could not create the project. Please try again.";
    } finally {
      els.saveProjectBtn.disabled = false;
      els.saveProjectBtn.textContent = appState.editingProjectId ? "Save Project" : "Create Project";
    }
  }

  async function archiveActiveProject() {
    const active = appState.projects.find((project) => project.id === appState.activeProjectId);
    if (!active || active.role !== "owner") return;
    if (!window.confirm(`Archive “${active.name}”? Members will no longer be able to open it.`)) return;
    try {
      await updateDoc(doc(db, "plannerProjects", active.id), {
        archived: true,
        updatedAt: serverTimestamp()
      });
      appState.activeProjectId = "default";
    } catch (error) {
      console.error("Could not archive project", error);
      window.alert("Could not archive this project. Please try again.");
    }
  }

  function openMembers() {
    const active = appState.projects.find((project) => project.id === appState.activeProjectId);
    if (!active || active.role !== "owner") return;
    els.memberForm.reset();
    appState.selectedMember = null;
    loadDirectoryUsers();
    els.memberError.textContent = "";
    els.membersModal.classList.add("is-open");
    els.membersModal.setAttribute("aria-hidden", "false");
    els.memberSelect.focus();
    if (appState.unsubscribeMembers) appState.unsubscribeMembers();
    appState.unsubscribeMembers = onSnapshot(
      collection(db, "plannerProjects", active.id, "members"),
      (snapshot) => renderMembers(snapshot.docs.map((item) => item.data())),
      (error) => {
        console.error("Could not load members", error);
        els.memberError.textContent = "Could not load project members.";
      }
    );
  }

  function closeMembers() {
    els.membersModal.classList.remove("is-open");
    els.membersModal.setAttribute("aria-hidden", "true");
    if (appState.unsubscribeMembers) {
      appState.unsubscribeMembers();
      appState.unsubscribeMembers = null;
    }
  }

  async function openAdminUsers() {
    if (!appState.isAdmin) return;
    els.adminUsersError.textContent = "";
    els.adminUsersModal.classList.add("is-open");
    els.adminUsersModal.setAttribute("aria-hidden", "false");
    await renderAdminUsers();
  }

  function closeAdminUsers() {
    els.adminUsersModal.classList.remove("is-open");
    els.adminUsersModal.setAttribute("aria-hidden", "true");
  }

  async function renderAdminUsers() {
    if (!appState.isAdmin) return;
    try {
      const [profilesSnapshot, adminsSnapshot] = await Promise.all([
        getDocs(collection(db, "plannerUsers")),
        getDocs(collection(db, "plannerAdmins"))
      ]);
      const admins = new Map(adminsSnapshot.docs.map((item) => [item.id, item.data()]));
      const users = profilesSnapshot.docs.map((item) => ({ uid: item.id, ...item.data() }))
        .sort((a, b) => String(a.displayName || a.email || "").localeCompare(String(b.displayName || b.email || "")));
      const isAdminUser = (user) => user.uid === BOOTSTRAP_ADMIN_UID || admins.has(user.uid);

      els.adminAccessUserSelect.replaceChildren(new Option("Choose a user", ""));
      users.forEach((user) => els.adminAccessUserSelect.add(new Option(user.displayName || user.email || user.uid, user.uid)));
      els.adminAccessProjectSelect.replaceChildren(new Option("Choose a project", ""));
      appState.adminProjects.filter((project) => project.archived !== true)
        .sort((a, b) => a.name.localeCompare(b.name))
        .forEach((project) => els.adminAccessProjectSelect.add(new Option(project.name, project.id)));
      els.adminAccessProjectSelect.value = appState.activeProjectId;
      void renderAdminProjectRole();

      els.adminUserList.replaceChildren();
      if (!users.length) {
        els.adminUserList.textContent = "No registered users are available yet.";
        return;
      }
      users.forEach((user) => {
        const row = document.createElement("div");
        row.className = "member-row admin-user-row";
        const details = document.createElement("span");
        const role = isAdminUser(user) ? "Admin" : "Normal";
        details.textContent = `${user.displayName || "Unnamed user"} — ${user.email || "No email"} — ${role}`;
        row.appendChild(details);
        if (user.uid !== appState.user.uid) {
          const roleButton = document.createElement("button");
          roleButton.type = "button";
          roleButton.className = "secondary-action";
          roleButton.textContent = isAdminUser(user) ? "Revoke admin" : "Make admin";
          roleButton.addEventListener("click", () => updateAdminRole(user, isAdminUser(user)));
          row.appendChild(roleButton);
          const revokeButton = document.createElement("button");
          revokeButton.type = "button";
          revokeButton.className = "danger-action";
          revokeButton.textContent = "Revoke app access";
          revokeButton.addEventListener("click", () => revokeApplicationAccess(user));
          row.appendChild(revokeButton);
        }
        els.adminUserList.appendChild(row);
      });
    } catch (error) {
      console.error("Could not load user access", error);
      els.adminUsersError.textContent = "Could not load user access. Check your administrator permissions.";
    }
  }

  async function createAdminInvitation(event) {
    event.preventDefault();
    if (!appState.isAdmin) return;
    const form = new FormData(els.adminInviteForm);
    const firstName = String(form.get("firstName") || "").trim();
    const lastName = String(form.get("lastName") || "").trim();
    const email = String(form.get("email") || "").trim().toLowerCase();
    const role = String(form.get("role") || "normal");
    if (!firstName || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !["normal", "admin"].includes(role)) {
      els.adminUsersError.textContent = "Enter a first name, valid email, and role.";
      return;
    }
    els.saveAdminInviteBtn.disabled = true;
    els.adminUsersError.textContent = "";
    try {
      await setDoc(doc(db, "plannerInvites", email), {
        email,
        firstName,
        lastName,
        role,
        createdBy: appState.user.uid,
        createdAt: serverTimestamp()
      });
      els.adminInviteForm.reset();
      els.adminUsersError.textContent = "Invitation saved. The user can create their own password from the sign-in screen.";
    } catch (error) {
      console.error("Could not create invitation", error);
      els.adminUsersError.textContent = "Could not create the invitation.";
    } finally {
      els.saveAdminInviteBtn.disabled = false;
    }
  }

  async function updateAdminRole(user, alreadyAdmin) {
    if (!appState.isAdmin || user.uid === appState.user.uid) return;
    try {
      if (alreadyAdmin) {
        await deleteDoc(doc(db, "plannerAdmins", user.uid));
      } else {
        await setDoc(doc(db, "plannerAdmins", user.uid), {
          uid: user.uid,
          email: user.email || "",
          displayName: user.displayName || "Unnamed user",
          grantedBy: appState.user.uid,
          grantedAt: serverTimestamp()
        });
      }
      await renderAdminUsers();
    } catch (error) {
      console.error("Could not update administrator role", error);
      els.adminUsersError.textContent = "Could not update the administrator role.";
    }
  }

  async function revokeApplicationAccess(user) {
    if (!appState.isAdmin || user.uid === appState.user.uid) return;
    try {
      await setDoc(doc(db, "plannerAccountRevocations", user.uid), {
        uid: user.uid,
        revokedBy: appState.user.uid,
        revokedAt: serverTimestamp()
      });
      els.adminUsersError.textContent = "Application access revoked for the selected user.";
    } catch (error) {
      console.error("Could not revoke application access", error);
      els.adminUsersError.textContent = "Could not revoke application access.";
    }
  }

  let adminProjectRoleRequest = 0;

  async function renderAdminProjectRole() {
    const request = ++adminProjectRoleRequest;
    const status = document.getElementById("adminProjectRoleStatus");
    const uid = els.adminAccessUserSelect.value;
    const projectId = els.adminAccessProjectSelect.value;
    if (!appState.isAdmin || !uid || !projectId) {
      status.textContent = "Choose a user and project to see their project membership.";
      return;
    }
    status.textContent = "Checking project membership…";
    try {
      const [member, revocation] = await Promise.all([
        getDoc(doc(db, "plannerProjects", projectId, "members", uid)),
        getDoc(doc(db, "plannerProjects", projectId, "accessRevocations", uid))
      ]);
      if (request !== adminProjectRoleRequest) return;
      const role = member.data()?.role;
      const roleLabels = { owner: "Owner", editor: "Editor", viewer: "Viewer" };
      const roleLabel = Object.hasOwn(roleLabels, role) ? roleLabels[role] : "";
      status.textContent = revocation.exists()
        ? "Project access has been revoked for this user."
        : roleLabel ? `Current project membership: ${roleLabel}` : "No project membership is assigned.";
    } catch (error) {
      if (request !== adminProjectRoleRequest) return;
      console.error("Could not read project membership", error);
      status.textContent = "Could not load the current project membership.";
    }
  }

  async function manageProjectAccess(event) {
    event.preventDefault();
    if (!appState.isAdmin) return;
    const form = new FormData(els.adminProjectAccessForm);
    const uid = String(form.get("uid") || "");
    const projectId = String(form.get("projectId") || "");
    const action = event.submitter?.dataset.accessAction || "revoke";
    const role = form.get("projectRole");
    if (!uid || !projectId) {
      els.adminUsersError.textContent = "Choose both a user and a project.";
      return;
    }
    if (action === "grant" && role !== "viewer" && role !== "editor") {
      els.adminUsersError.textContent = "Choose Viewer or Editor for project access.";
      return;
    }
    try {
      const batch = writeBatch(db);
      const memberRef = doc(db, "plannerProjects", projectId, "members", uid);
      const pointerRef = doc(db, "plannerUserProjects", uid, "projects", projectId);
      const revocationRef = doc(db, "plannerProjects", projectId, "accessRevocations", uid);
      const [userSnapshot, projectSnapshot] = await Promise.all([
        getDoc(doc(db, "plannerUsers", uid)),
        getDoc(doc(db, "plannerProjects", projectId))
      ]);
      if (!projectSnapshot.exists()) throw new Error("Selected project is unavailable.");
      const isProjectOwner = projectSnapshot.data().ownerId === uid;
      if (action === "grant") {
        if (!isProjectOwner) {
          const user = userSnapshot.data();
          batch.set(memberRef, {
            uid,
            displayName: user?.displayName || user?.email || "Unnamed user",
            role,
            addedAt: serverTimestamp()
          });
          batch.set(pointerRef, { role, addedAt: serverTimestamp() });
        }
        batch.delete(revocationRef);
        els.adminUsersError.textContent = isProjectOwner
          ? "Project owner access restored for the selected user."
          : `Project access granted as ${role === "editor" ? "Editor" : "Viewer"} for the selected user.`;
      } else {
        if (!isProjectOwner) {
          batch.delete(memberRef);
          batch.delete(pointerRef);
        }
        batch.set(revocationRef, {
          uid,
          revokedBy: appState.user.uid,
          revokedAt: serverTimestamp()
        });
        els.adminUsersError.textContent = "Project access revoked for the selected user.";
      }
      await batch.commit();
      void renderAdminProjectRole();
    } catch (error) {
      console.error(`Could not ${action} project access`, error);
      els.adminUsersError.textContent = `Could not ${action} project access.`;
    }
  }

  function renderMembers(members) {
    els.memberList.innerHTML = "";
    members.sort((a, b) => a.role.localeCompare(b.role)).forEach((member) => {
      const row = document.createElement("div");
      row.className = "member-row";
      const name = member.displayName || (member.uid === appState.user.uid ? appState.user.displayName || appState.user.email : "Unnamed user");
      const label = document.createElement("span");
      label.textContent = `${name} — ${member.role}`;
      row.appendChild(label);
      if (member.role !== "owner") {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "danger-action member-remove";
        remove.textContent = "Remove";
        remove.addEventListener("click", () => removeMember(member.uid, name));
        row.appendChild(remove);
      }
      els.memberList.appendChild(row);
    });
  }

  async function removeMember(uid, displayName) {
    const active = appState.projects.find((project) => project.id === appState.activeProjectId);
    if (!active || active.role !== "owner" || !window.confirm(`Remove ${displayName} from this project?`)) return;
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, "plannerProjects", active.id, "members", uid));
      batch.delete(doc(db, "plannerUserProjects", uid, "projects", active.id));
      await batch.commit();
    } catch (error) {
      console.error("Could not remove member", error);
      els.memberError.textContent = "Could not remove that member. Please try again.";
    }
  }

  async function addMember(event) {
    event.preventDefault();
    const active = appState.projects.find((project) => project.id === appState.activeProjectId);
    const selected = appState.selectedMember;
    const form = new FormData(els.memberForm);
    const uid = selected?.uid;
    const role = String(form.get("role") || "viewer");
    if (!active || active.role !== "owner" || !uid) {
      els.memberError.textContent = "Choose a user from the dropdown.";
      return;
    }
    els.saveMemberBtn.disabled = true;
    els.memberError.textContent = "";
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, "plannerProjects", active.id, "members", uid), {
        uid,
        displayName: selected.displayName,
        role,
        addedAt: serverTimestamp()
      });
      batch.set(doc(db, "plannerUserProjects", uid, "projects", active.id), {
        role,
        addedAt: serverTimestamp()
      });
      await batch.commit();
      els.memberForm.reset();
      appState.selectedMember = null;
    } catch (error) {
      console.error("Could not add member", error);
      els.memberError.textContent = "Could not add that member. Please try again.";
    } finally {
      els.saveMemberBtn.disabled = false;
    }
  }

  async function loadDirectoryUsers() {
    els.memberSelect.innerHTML = '<option value="">Loading users...</option>';
    try {
      const results = await getDocs(query(
        collection(db, "plannerDirectory"),
        orderBy("displayName")
      ));
      const active = appState.projects.find((project) => project.id === appState.activeProjectId);
      const currentMembers = active
        ? await getDocs(collection(db, "plannerProjects", active.id, "members"))
        : null;
      const existingUids = new Set((currentMembers?.docs || []).map((item) => {
        const member = item.data() || {};
        return String(member.uid || item.id || "");
      }));
      els.memberSelect.innerHTML = '<option value="">Choose a user</option>';
      let availableCount = 0;
      results.docs.forEach((item) => {
        const user = item.data() || {};
        const uid = String(user.uid || item.id || "").trim();
        const displayName = String(user.displayName || "").trim();
        if (!uid || !displayName || existingUids.has(uid)) return;
        const option = document.createElement("option");
        option.value = uid;
        option.textContent = displayName;
        option.dataset.displayName = displayName;
        els.memberSelect.appendChild(option);
        availableCount += 1;
      });
      if (availableCount === 0) els.memberSelect.innerHTML = '<option value="">No new users available to add</option>';
    } catch (error) {
      console.error("Could not load users", error);
      els.memberSelect.innerHTML = '<option value="">Could not load users</option>';
      els.memberError.textContent = "Could not load users. Please try again.";
    }
  }

  function selectMember() {
    const option = els.memberSelect.options[els.memberSelect.selectedIndex];
    appState.selectedMember = option?.value ? {
      uid: option.value,
      displayName: option.dataset.displayName
    } : null;
    els.memberError.textContent = "";
  }

  function showLoadError() {
    clearBoardColumns();
    const errorMessage = document.createElement("div");
    errorMessage.className = "empty-column";
    errorMessage.textContent = "Could not load planning data. Check your Firebase access and try again.";
    els.todoList.appendChild(errorMessage);
  }

  function applyPersistedStatuses() {
    try {
      const json = localStorage.getItem(STORAGE_KEYS.statusMap);
      if (!json) return;
      const statusMap = JSON.parse(json);
      appState.allTasks.forEach((task) => {
        const savedStatus = statusMap[task.id];
        if (COLUMN_KEYS.includes(savedStatus)) updateTaskStatus(task.id, savedStatus);
      });
    } catch (error) {
      console.warn("Could not restore task statuses", error);
    }
  }

  function persistStatusMap() {
    try {
      const statusMap = appState.allTasks.reduce((acc, task) => {
        acc[task.id] = task.statusKey;
        return acc;
      }, {});
      localStorage.setItem(STORAGE_KEYS.statusMap, JSON.stringify(statusMap));
    } catch (error) {
      console.warn("Could not persist task statuses", error);
    }
  }

  function loadPreferences() {
    try {
      const json = localStorage.getItem(STORAGE_KEYS.preferences);
      if (!json) return;
      const prefs = JSON.parse(json);

      if (prefs.filters) {
        appState.filters.pi = prefs.filters.pi || "all";
        appState.filters.sprint = prefs.filters.sprint || "all";
        appState.filters.feature = prefs.filters.feature || "all";
        appState.filters.assignee = prefs.filters.assignee || "all";
        appState.filters.status = prefs.filters.status || "all";
        appState.filters.search = prefs.filters.search || "";
      }

      if (prefs.sortBy) appState.sortBy = prefs.sortBy;
      if (typeof prefs.activeProjectId === "string") appState.activeProjectId = prefs.activeProjectId;
      if (prefs.activeView) appState.activeView = prefs.activeView;
      if (prefs.calendarMonth) appState.calendarMonth = prefs.calendarMonth;

      if (prefs.wipLimits) {
        appState.wipLimits.todo = Number.isInteger(prefs.wipLimits.todo) ? prefs.wipLimits.todo : null;
        appState.wipLimits.inprogress = Number.isInteger(prefs.wipLimits.inprogress) ? prefs.wipLimits.inprogress : null;
        appState.wipLimits.done = Number.isInteger(prefs.wipLimits.done) ? prefs.wipLimits.done : null;
      }
    } catch (error) {
      console.warn("Could not load preferences", error);
    }
  }

  function persistPreferences() {
    try {
      localStorage.setItem(
        STORAGE_KEYS.preferences,
        JSON.stringify({
          filters: appState.filters,
          sortBy: appState.sortBy,
          wipLimits: appState.wipLimits,
          activeProjectId: appState.activeProjectId,
          activeView: appState.activeView,
          calendarMonth: appState.calendarMonth
        })
      );
    } catch (error) {
      console.warn("Could not persist preferences", error);
    }
  }

  function applyPreferencesToControls() {
    setSelectValue(els.piFilter, appState.filters.pi);
    setSelectValue(els.sprintFilter, appState.filters.sprint);
    setSelectValue(els.featureFilter, appState.filters.feature);
    setSelectValue(els.assigneeFilter, appState.filters.assignee);
    setSelectValue(els.statusFilter, appState.filters.status);

    els.searchInput.value = appState.filters.search;
    els.sortBy.value = appState.sortBy;
    els.todoLimit.value = appState.wipLimits.todo ?? "";
    els.inprogressLimit.value = appState.wipLimits.inprogress ?? "";
    els.doneLimit.value = appState.wipLimits.done ?? "";

    const monthValues = Array.from(els.calendarMonth.options).map((opt) => opt.value);
    els.calendarMonth.value = monthValues.includes(appState.calendarMonth) ? appState.calendarMonth : monthValues[0];
    appState.calendarMonth = els.calendarMonth.value;
  }

  function setSelectValue(selectEl, value) {
    const values = Array.from(selectEl.options).map((opt) => opt.value);
    selectEl.value = values.includes(value) ? value : "all";

    if (selectEl === els.piFilter) appState.filters.pi = selectEl.value;
    if (selectEl === els.sprintFilter) appState.filters.sprint = selectEl.value;
    if (selectEl === els.featureFilter) appState.filters.feature = selectEl.value;
    if (selectEl === els.assigneeFilter) appState.filters.assignee = selectEl.value;
    if (selectEl === els.statusFilter) appState.filters.status = selectEl.value;
  }

  async function onLogoutClick() {
    if (appState.unsubscribeTasks) appState.unsubscribeTasks();
    if (appState.unsubscribeTaskUpdatesFeed) appState.unsubscribeTaskUpdatesFeed();
    if (appState.unsubscribeViewedTaskUpdates) appState.unsubscribeViewedTaskUpdates();
    await signOutUser();
    window.location.replace("login.html");
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  init();
})();
