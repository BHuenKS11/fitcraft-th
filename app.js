/* =====================================================================
   FitCraft TH — Core Engine, Interactive Planner, Workouts & Charts
   ===================================================================== */

const STORAGE_KEY = "fitcraft_th_state_v1";

const DEFAULT_STATE = {
  activeTab: "planner",
  gender: "male",
  physique: "lean",
  goal: "lose_fat",
  age: 28,
  height: 172,
  weight: 74,
  targetWeight: 67,
  activity: 1.375,
  lifestyle: "busy",      // busy | flexible
  location: "home",       // home | gym
  homeEquipment: [],      // e.g. ["dumbbells", "pullup_bar", "treadmill"]
  customEquipment: [],    // e.g. [{ name: "จักรยานปั่น", mapsTo: "treadmill" }]
  level: "beginner",      // beginner | pro
  selectedDayIdx: 0,      // 0..6 (Mon..Sun)
  mealMode: "busy",       // busy | prep
  mealIndices: { breakfast: 0, lunch: 0, pre_workout: 0, post_workout: 0, dinner: 0 },
  pinnedMeals: {},        // { breakfast?: true, pre_workout?: true, ... }
  canteenSlot: "lunch",
  canteenStyle: "tray",   // tray (กับข้าวถาด) | ordered (ร้านตามสั่ง)
  canteenInput: "",
  customMeals: {},        // { breakfast?, lunch?, snack?, dinner? }
  waterCount: 0,
  calorieCalibration: 0,  // adaptive kcal offset from real weight check-ins
  checkedExercises: {},   // { "dayIdx_exId": true }
  workoutHistory: [],     // [{ id, date, dayLabel, title, completedCount, totalCount, location, level, note }]
  dailyWeekOffset: 0,     // 0 = current real week (Mon-Sun)
  selectedCalendarDate: null, // "YYYY-MM-DD"
  dayShifts: {},          // { "YYYY-MM-DD": "normal" | "ot" | "dayoff" | "custom" }
  customTimes: {},        // { "YYYY-MM-DD": { wake, lunch, workEnd, workout, sleep } }
  dailyChecks: {},        // { "YYYY-MM-DD_stepKey": true }
  checkins: []            // [{ id, date, weight, waist?, note }]
};

let state = loadState();

// Timer state (in-memory)
let timerTotalSec = 60;
let timerRemainSec = 60;
let timerInterval = null;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      mealIndices: { ...DEFAULT_STATE.mealIndices, ...(parsed.mealIndices || {}) },
      pinnedMeals: { ...(parsed.pinnedMeals || {}) },
      customMeals: { ...(parsed.customMeals || {}) },
      checkedExercises: { ...(parsed.checkedExercises || {}) },
      workoutHistory: Array.isArray(parsed.workoutHistory) ? parsed.workoutHistory : [],
      dayShifts: { ...(parsed.dayShifts || {}) },
      customTimes: { ...(parsed.customTimes || {}) },
      dailyChecks: { ...(parsed.dailyChecks || {}) },
      homeEquipment: Array.isArray(parsed.homeEquipment) ? parsed.homeEquipment : [],
      customEquipment: Array.isArray(parsed.customEquipment) ? parsed.customEquipment : [],
      checkins: Array.isArray(parsed.checkins) ? parsed.checkins : []
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

/* ================= PHYSIOLOGY & METRICS ENGINE ================= */
function getPhysiqueObj() {
  const list = PHYSIQUES[state.gender] || PHYSIQUES.male;
  return list.find((p) => p.id === state.physique) || list[0];
}

function calculatePlan() {
  const age = clamp(Number(state.age) || 28, 15, 80);
  const height = clamp(Number(state.height) || 170, 130, 220);
  const weight = clamp(Number(state.weight) || 70, 35, 180);
  const targetWeight = clamp(Number(state.targetWeight) || weight, 35, 160);
  const activity = Number(state.activity) || 1.375;

  const heightM = height / 100;
  const bmi = weight / (heightM * heightM);

  // Asian BMI Cutoffs (WHO Asia-Pacific)
  let bmiLabel = "สมส่วน (ปกติ)";
  let bmiColor = "#059669";
  if (bmi < 18.5) {
    bmiLabel = "น้ำหนักน้อยกว่าเกณฑ์";
    bmiColor = "#2563eb";
  } else if (bmi < 23.0) {
    bmiLabel = "สมส่วน สุขภาพดี";
    bmiColor = "#059669";
  } else if (bmi < 25.0) {
    bmiLabel = "ท้วม / เริ่มมีไขมันสะสม";
    bmiColor = "#d97706";
  } else if (bmi < 30.0) {
    bmiLabel = "น้ำหนักเกิน (อ้วนระดับ 1)";
    bmiColor = "#ea580c";
  } else {
    bmiLabel = "อ้วนระดับ 2 (ควรลดไขมัน)";
    bmiColor = "#dc2626";
  }

  const idealMin = Math.round(18.5 * heightM * heightM);
  const idealMax = Math.round(22.9 * heightM * heightM);

  // BMR (Mifflin-St Jeor)
  const bmr = Math.round(
    10 * weight + 6.25 * height - 5 * age + (state.gender === "male" ? 5 : -161)
  );

  // Workout daily averaged burn bonus
  const workoutBonus = state.lifestyle === "flexible" ? 210 : 120;
  const tdee = Math.round(bmr * activity + workoutBonus);

  const goalMeta = GOAL_META[state.goal] || GOAL_META.lose_fat;
  const physique = getPhysiqueObj();

  let calDelta = goalMeta.calDelta;
  if (state.goal === "lose_fat" && weight > 85) {
    calDelta = -500;
  } else if (state.goal === "build_muscle" && state.lifestyle === "flexible") {
    calDelta = 320;
  }

  const minFloor = state.gender === "male" ? 1500 : 1250;
  const calibration = clamp(Number(state.calorieCalibration) || 0, -400, 400);
  const targetCalories = Math.max(minFloor, Math.round((tdee + calDelta + calibration) / 10) * 10);
  const actualDelta = targetCalories - tdee;

  // Macros
  const refWeight = state.goal === "lose_fat" ? Math.min(weight, targetWeight + 6) : weight;
  const proteinG = Math.round(clamp(refWeight * physique.proteinPerKg, 75, 220));
  const fatCalories = targetCalories * (state.goal === "lose_fat" ? 0.25 : 0.27);
  const fatG = Math.round(fatCalories / 9);
  const remainCal = Math.max(360, targetCalories - proteinG * 4 - fatG * 9);
  const carbsG = Math.round(remainCal / 4);

  // Water target (ml -> liters)
  const waterLiters = Number(
    clamp((weight * 35 + (state.lifestyle === "flexible" ? 500 : 300)) / 1000, 1.8, 4.2).toFixed(1)
  );
  const waterGlasses = Math.round((waterLiters * 1000) / 250);

  // Schedule summary
  const daysPerWeek = state.lifestyle === "busy" ? 4 : 5;
  const durationLabel = state.lifestyle === "busy"
    ? (state.level === "pro" ? "25–35 นาที" : "20–30 นาที")
    : (state.level === "pro" ? "55–70 นาที" : "45–55 นาที");

  // Timeline calculation
  const deltaKg = Number((targetWeight - weight).toFixed(1));
  let weeklyRate = 0;
  let weeks = 12;
  let paceText = "แผนปั้นหุ่นมาตรฐาน 12 สัปดาห์";

  if (state.goal === "lose_fat" || deltaKg <= -1.5) {
    const safeLossRate = Math.min(
      weight * 0.0085,
      state.lifestyle === "flexible" ? 0.65 : 0.5
    );
    weeklyRate = -Number(Math.max(0.35, safeLossRate).toFixed(2));
    const lossNeeded = Math.abs(deltaKg) >= 1.5 ? Math.abs(deltaKg) : 4.5;
    weeks = clamp(Math.round(lossNeeded / Math.abs(weeklyRate)), 4, 36);
    paceText = `ลดปลอดภัย ~${Math.abs(weeklyRate).toFixed(2)} กก./สัปดาห์`;
  } else if (state.goal === "build_muscle" || deltaKg >= 1.5) {
    weeklyRate = state.lifestyle === "flexible" ? 0.32 : 0.22;
    const gainNeeded = Math.abs(deltaKg) >= 1.5 ? Math.abs(deltaKg) : 3.5;
    weeks = clamp(Math.round(gainNeeded / weeklyRate), 8, 36);
    paceText = `เพิ่มกล้ามคลีน ~+${weeklyRate.toFixed(2)} กก./สัปดาห์`;
  } else {
    weeklyRate = -0.15;
    weeks = 12;
    paceText = "ลดไขมัน + สร้างกล้าม (Recomp)";
  }

  return {
    age, height, weight, targetWeight,
    bmi: Number(bmi.toFixed(1)),
    bmiLabel, bmiColor, idealMin, idealMax,
    bmr, tdee, targetCalories, actualDelta,
    proteinG, carbsG, fatG,
    waterLiters, waterGlasses,
    daysPerWeek, durationLabel,
    deltaKg, weeklyRate, weeks, paceText,
    physique, goalMeta
  };
}

/* ================= EXERCISE VISUAL DEMO (ANIMATED SVG) & VIDEO LINKS ================= */
function getExerciseVideoLinks(ex) {
  const cleanTh = ex.nameTh.replace(/\s*\([^)]*\)/g, "").trim();
  const qTh = encodeURIComponent(`วิธีเล่น ${ex.nameEn} ${cleanTh} ท่าที่ถูกต้อง`);
  const qEn = encodeURIComponent(`${ex.nameEn} proper form tutorial`);
  return {
    thUrl: `https://www.youtube.com/results?search_query=${qTh}`,
    enUrl: `https://www.youtube.com/results?search_query=${qEn}`
  };
}

function getExerciseDemoType(exId) {
  const map = {
    home_squat: "squat",
    home_db_goblet_squat: "squat",
    gym_squat_legpress: "squat",
    home_pushup: "pushup",
    home_band_chest: "pushup",
    home_upper_chest: "pushup",
    home_lower_chest: "pushup",
    home_db_chest_press: "bench_press",
    home_bench_db_press: "bench_press",
    gym_bench_press: "bench_press",
    gym_incline_db_press: "bench_press",
    gym_lower_chest_dip: "bench_press",
    home_lunge: "lunge",
    home_bulgarian_bench: "lunge",
    home_glute_bridge: "glute_bridge",
    home_band_glute: "glute_bridge",
    gym_rdl_hipthrust: "glute_bridge",
    home_row: "row",
    home_band_row: "row",
    gym_seated_row: "row",
    home_superman: "row",
    home_pullup: "pulldown",
    gym_lat_pulldown: "pulldown",
    home_shoulder_press: "shoulder_press",
    home_lateral_raise: "lateral_raise",
    home_rear_delt: "lateral_raise",
    gym_cable_fly_shoulder: "lateral_raise",
    home_tricep_dip: "arms",
    home_db_bicep_tricep: "arms",
    home_traps_forearm: "arms",
    gym_arms_superset: "arms",
    home_rdl: "hinge",
    home_kb_swing: "hinge",
    home_calf_raise: "squat",
    gym_leg_curl_calf: "lunge",
    home_plank: "plank",
    home_ab_wheel: "plank",
    home_bicycle_crunch: "crunch",
    home_oblique_twist: "crunch",
    home_hanging_leg_raise: "crunch",
    gym_core_cable: "crunch",
    home_mountain_climber: "cardio",
    home_burpee: "cardio",
    home_cardio_machine: "cardio",
    gym_incline_walk: "cardio"
  };
  return map[exId] || "squat";
}

function getExerciseDemoSvg(ex) {
  const type = getExerciseDemoType(ex.id);
  const floor = `<line x1="16" y1="102" x2="104" y2="102" stroke="#CBD5E1" stroke-width="3" stroke-linecap="round"/>`;

  const templates = {
    squat: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <g class="anim-bob">
        <circle cx="62" cy="24" r="8.5" fill="#0F172A"/>
        <path d="M62 34 L54 62" stroke="#0F172A" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M60 40 L78 46" stroke="#334155" stroke-width="5" stroke-linecap="round"/>
        <rect x="76" y="40" width="8" height="12" rx="2.5" fill="#EA580C"/>
        <path d="M54 62 L72 74 L68 96" stroke="#059669" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="54" cy="62" r="5" fill="#10B981" opacity="0.45"/>
      </g>
      <path d="M26 42 V72 M21 66 L26 72 L31 66 M21 48 L26 42 L31 48" stroke="#059669" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`,

    pushup: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <g class="anim-bob">
        <circle cx="88" cy="56" r="7.5" fill="#0F172A"/>
        <path d="M80 62 L30 78" stroke="#0F172A" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M74 64 L78 88" stroke="#059669" stroke-width="5.5" stroke-linecap="round"/>
        <circle cx="72" cy="66" r="6" fill="#10B981" opacity="0.45"/>
      </g>
      <path d="M88 26 V42 M83 37 L88 42 L93 37" stroke="#EA580C" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`,

    bench_press: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <rect x="24" y="76" width="66" height="8" rx="4" fill="#94A3B8"/>
      <line x1="34" y1="84" x2="34" y2="100" stroke="#64748B" stroke-width="4" stroke-linecap="round"/>
      <line x1="80" y1="84" x2="80" y2="100" stroke="#64748B" stroke-width="4" stroke-linecap="round"/>
      <circle cx="84" cy="66" r="7" fill="#0F172A"/>
      <path d="M76 70 H42 L30 96" stroke="#0F172A" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
      <g class="anim-press">
        <path d="M64 68 L64 40" stroke="#059669" stroke-width="5.5" stroke-linecap="round"/>
        <line x1="48" y1="38" x2="80" y2="38" stroke="#0F172A" stroke-width="4" stroke-linecap="round"/>
        <rect x="44" y="30" width="7" height="16" rx="2" fill="#EA580C"/>
        <rect x="77" y="30" width="7" height="16" rx="2" fill="#EA580C"/>
      </g>
    </svg>`,

    lunge: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <g class="anim-bob">
        <circle cx="60" cy="24" r="8" fill="#0F172A"/>
        <path d="M60 33 V60" stroke="#0F172A" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M60 60 L78 72 L78 96" stroke="#059669" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M60 60 L44 78 L34 94" stroke="#334155" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
        <rect x="52" y="54" width="6" height="12" rx="2" fill="#EA580C"/>
      </g>
      <path d="M96 44 V70 M91 65 L96 70 L101 65 M91 49 L96 44 L101 49" stroke="#059669" stroke-width="2.2" stroke-linecap="round"/>
    </svg>`,

    glute_bridge: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <circle cx="24" cy="88" r="7.5" fill="#0F172A"/>
      <g class="anim-hip">
        <path d="M32 90 L64 68 L84 74 L92 98" stroke="#059669" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="64" cy="68" r="7" fill="#EA580C" opacity="0.45"/>
      </g>
      <path d="M64 34 V54 M59 39 L64 34 L69 39" stroke="#059669" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`,

    row: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <circle cx="80" cy="36" r="8" fill="#0F172A"/>
      <path d="M74 44 L48 64 L44 98 M48 64 L64 98" stroke="#0F172A" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
      <g class="anim-pull-x">
        <path d="M68 48 L56 66 L74 74" stroke="#059669" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
        <rect x="70" y="68" width="12" height="10" rx="3" fill="#EA580C"/>
      </g>
      <path d="M40 42 H24 M29 37 L24 42 L29 47" stroke="#059669" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`,

    pulldown: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      <line x1="20" y1="20" x2="100" y2="20" stroke="#475569" stroke-width="5" stroke-linecap="round"/>
      <g class="anim-pull-down">
        <circle cx="60" cy="48" r="8" fill="#0F172A"/>
        <path d="M60 58 V88" stroke="#0F172A" stroke-width="7" stroke-linecap="round"/>
        <path d="M36 22 L44 54 L60 60 L76 54 L84 22" stroke="#059669" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M54 88 L48 106 M66 88 L72 106" stroke="#334155" stroke-width="5" stroke-linecap="round"/>
      </g>
    </svg>`,

    shoulder_press: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <circle cx="60" cy="40" r="8" fill="#0F172A"/>
      <path d="M60 49 V78 M60 78 L50 100 M60 78 L70 100" stroke="#0F172A" stroke-width="6" stroke-linecap="round"/>
      <g class="anim-press">
        <path d="M48 54 L36 30 M72 54 L84 30" stroke="#059669" stroke-width="5.5" stroke-linecap="round"/>
        <rect x="28" y="24" width="16" height="7" rx="2.5" fill="#EA580C"/>
        <rect x="76" y="24" width="16" height="7" rx="2.5" fill="#EA580C"/>
      </g>
    </svg>`,

    lateral_raise: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <circle cx="60" cy="28" r="8" fill="#0F172A"/>
      <path d="M60 37 V74 M60 74 L50 100 M60 74 L70 100" stroke="#0F172A" stroke-width="6" stroke-linecap="round"/>
      <g class="anim-lat-l">
        <path d="M48 42 L42 68" stroke="#059669" stroke-width="5.5" stroke-linecap="round"/>
        <rect x="37" y="65" width="9" height="6" rx="2" fill="#EA580C"/>
      </g>
      <g class="anim-lat-r">
        <path d="M72 42 L78 68" stroke="#059669" stroke-width="5.5" stroke-linecap="round"/>
        <rect x="74" y="65" width="9" height="6" rx="2" fill="#EA580C"/>
      </g>
    </svg>`,

    arms: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <circle cx="56" cy="26" r="8" fill="#0F172A"/>
      <path d="M56 35 V74 M56 74 L48 100 M56 74 L66 100" stroke="#0F172A" stroke-width="6" stroke-linecap="round"/>
      <path d="M62 40 L64 58" stroke="#059669" stroke-width="6" stroke-linecap="round"/>
      <g class="anim-curl">
        <path d="M64 58 L82 70" stroke="#059669" stroke-width="5.5" stroke-linecap="round"/>
        <circle cx="85" cy="72" r="5.5" fill="#EA580C"/>
      </g>
    </svg>`,

    hinge: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <path d="M54 64 L58 100" stroke="#0F172A" stroke-width="6.5" stroke-linecap="round"/>
      <g class="anim-swing">
        <circle cx="76" cy="34" r="8" fill="#0F172A"/>
        <path d="M54 64 L70 42" stroke="#059669" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M68 46 L86 64" stroke="#334155" stroke-width="5" stroke-linecap="round"/>
        <circle cx="90" cy="68" r="7.5" fill="#EA580C"/>
      </g>
    </svg>`,

    plank: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <circle cx="90" cy="68" r="7.5" fill="#0F172A"/>
      <path d="M82 74 L24 88" stroke="#0F172A" stroke-width="6.5" stroke-linecap="round"/>
      <path d="M78 76 L76 96 L88 96" stroke="#334155" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
      <ellipse cx="56" cy="82" rx="14" ry="5" fill="#10B981" class="anim-pulse"/>
    </svg>`,

    crunch: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      ${floor}
      <g class="anim-hip">
        <circle cx="30" cy="72" r="7.5" fill="#0F172A"/>
        <path d="M36 78 L58 92 L78 72 L94 80" stroke="#059669" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="58" cy="84" r="6" fill="#EA580C" opacity="0.5"/>
      </g>
    </svg>`,

    cardio: `<svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
      <line x1="18" y1="100" x2="104" y2="86" stroke="#94A3B8" stroke-width="5" stroke-linecap="round"/>
      <g class="anim-stride">
        <circle cx="64" cy="24" r="8" fill="#0F172A"/>
        <path d="M62 34 L56 62" stroke="#0F172A" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M60 42 L78 48 M60 42 L44 52" stroke="#334155" stroke-width="5" stroke-linecap="round"/>
        <path d="M56 62 L76 74 L82 90" stroke="#059669" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M56 62 L40 76 L32 92" stroke="#EA580C" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
      <path d="M22 40 H36 M18 52 H32" stroke="#10B981" stroke-width="2.6" stroke-linecap="round"/>
    </svg>`
  };

  return templates[type] || templates.squat;
}

/* ================= PERSONALIZED WEIGHT / LOAD RECOMMENDER ================= */
function roundWeightStep(kg) {
  if (kg <= 5) return Math.max(1, Math.round(kg * 2) / 2); // 0.5 kg steps (1, 1.5, 2, 2.5...)
  if (kg <= 20) return Math.round(kg);                     // 1 kg steps
  return Math.round(kg / 2.5) * 2.5;                       // 2.5 kg plate steps
}

function fmtKg(val) {
  return Number.isInteger(val) ? String(val) : val.toFixed(1);
}

function getRecommendedLoad(ex, plan) {
  const isMale = state.gender === "male";
  const isPro = state.level === "pro";
  // Reference lean-ish body weight so beginners with high BMI don't get unsafe loads
  const refW = clamp(plan.weight, isMale ? 55 : 44, isMale ? 85 : 68);
  const scale = refW / (isMale ? 70 : 55); // ~0.8 to 1.25

  // Helper to format min-max range neatly (optionally in 2.5 kg gym plate steps for barbells/cables)
  const rangeStr = (minBase, maxBase, step25 = false) => {
    const rFn = step25 ? (v) => Math.max(2.5, Math.round(v / 2.5) * 2.5) : roundWeightStep;
    const lo = rFn(minBase * scale);
    const minGap = step25 ? 5 : (lo < 5 ? 1 : 2);
    const hi = Math.max(lo + minGap, rFn(maxBase * scale));
    return `${fmtKg(lo)}–${fmtKg(hi)} กก.`;
  };

  // Exercise-specific load profiles tailored to Male/Female & Beginner/Pro
  const profiles = {
    // Home Dumbbells & Equipment
    home_db_chest_press: () => {
      const r = isMale
        ? (isPro ? rangeStr(14, 20) : rangeStr(6, 10))
        : (isPro ? rangeStr(7, 11) : rangeStr(3, 5));
      return { short: `ดัมเบลข้างละ ${r}`, detail: `เลือกดัมเบลข้างละ ${r} (รวม 2 ข้าง) ที่ยกครบเซ็ตแล้ว 2 ครั้งสุดท้ายรู้สึกตึงแต่ยังคุมศอกมุม 45° ได้` };
    },
    home_bench_db_press: () => {
      const r = isMale
        ? (isPro ? rangeStr(16, 24) : rangeStr(7, 10))
        : (isPro ? rangeStr(8, 12) : rangeStr(3, 6));
      return { short: `ดัมเบลข้างละ ${r}`, detail: `ดัมเบลข้างละ ${r} (หรือบาร์เบลรวมแกน ${isMale ? (isPro ? rangeStr(50, 70) : rangeStr(25, 35)) : (isPro ? rangeStr(25, 40) : "บาร์เปล่า 15–20 กก.")})` };
    },
    home_db_goblet_squat: () => {
      const r = isMale
        ? (isPro ? rangeStr(16, 24) : rangeStr(8, 12))
        : (isPro ? rangeStr(10, 16) : rangeStr(5, 8));
      return { short: `ดัมเบล/KB 1 ลูก ${r}`, detail: `ถือดัมเบลหรือเคตเทิลเบล 1 ลูกหนัก ${r} แนบอก (หากใช้น้ำหนักเบาเกินไปให้ลงช้า 3 วิ)` };
    },
    home_db_bicep_tricep: () => {
      const r = isMale
        ? (isPro ? rangeStr(10, 14) : rangeStr(4, 7))
        : (isPro ? rangeStr(5, 8) : rangeStr(2, 4));
      return { short: `ดัมเบลข้างละ ${r}`, detail: `หน้าแขนใช้ดัมเบลข้างละ ${r} • ส่วนหลังแขน Overhead ใช้ 1 ลูกสองมือหนักเท่ากับ 1.5 เท่าของข้างเดียว` };
    },
    home_row: () => {
      const r = isMale
        ? (isPro ? rangeStr(14, 22) : rangeStr(6, 10))
        : (isPro ? rangeStr(8, 12) : rangeStr(4, 6));
      return { short: `ดัมเบลข้างละ ${r}`, detail: `กล้ามเนื้อหลังแข็งแรงกว่าแขน สามารถใช้ดัมเบลข้างละ ${r} (ถ้าไม่มีดัมเบลใช้กระเป๋าเป้ใส่ขวดน้ำ 5–8 กก.)` };
    },
    home_shoulder_press: () => {
      const r = isMale
        ? (isPro ? rangeStr(12, 18) : rangeStr(5, 8))
        : (isPro ? rangeStr(6, 9) : rangeStr(2.5, 4.5));
      return { short: `ดัมเบลข้างละ ${r}`, detail: `ดันไหล่ใช้ดัมเบลข้างละ ${r} (หรือบาร์เบลรวมแกน ${isMale ? (isPro ? rangeStr(35, 50) : rangeStr(20, 25)) : (isPro ? rangeStr(20, 27.5) : "บาร์เปล่า 10–15 กก.")})` };
    },
    home_lateral_raise: () => {
      const r = isMale
        ? (isPro ? rangeStr(7, 11) : rangeStr(3, 5))
        : (isPro ? rangeStr(4, 6) : rangeStr(1.5, 3));
      return { short: `ดัมเบลเบาข้างละ ${r}`, detail: `ท่าไหล่ข้างต้องใช้น้ำหนักเบา (${r}/ข้าง) เพื่อไม่ให้บ่าเกร็งและคุมจังหวะได้เต็มที่` };
    },
    home_rdl: () => {
      const r = isMale
        ? (isPro ? rangeStr(14, 22) : rangeStr(6, 10))
        : (isPro ? rangeStr(10, 16) : rangeStr(4, 8));
      return { short: `ดัมเบลข้างละ ${r}`, detail: `ถือดัมเบล 2 ข้าง ข้างละ ${r} (หรือบาร์เบลรวมแกน ${isMale ? (isPro ? rangeStr(55, 80) : rangeStr(30, 40)) : (isPro ? rangeStr(35, 55) : rangeStr(20, 30))})` };
    },
    home_lunge: () => {
      const r = isMale
        ? (isPro ? rangeStr(10, 16) : rangeStr(4, 8))
        : (isPro ? rangeStr(6, 10) : rangeStr(2, 5));
      return { short: isPro ? `ดัมเบลข้างละ ${r}` : `ตัวเปล่า หรือข้างละ ${r}`, detail: isPro ? `ถือดัมเบลข้างละ ${r} เพิ่มแรงต้านให้ก้นและต้นขา` : `เริ่มจากน้ำหนักตัวเปล่าก่อน พอครบ 12 ครั้งสบายๆ ค่อยถือดัมเบลข้างละ ${r}` };
    },
    home_bulgarian_bench: () => {
      const r = isMale
        ? (isPro ? rangeStr(10, 16) : rangeStr(4, 7))
        : (isPro ? rangeStr(6, 12) : rangeStr(2, 5));
      return { short: isPro ? `ดัมเบลข้างละ ${r}` : `ตัวเปล่า / ข้างละ ${r}`, detail: `ท่านี้หนักมากโดยธรรมชาติ มือใหม่เริ่มตัวเปล่าหรือถือข้างละ ${r} • มืออาชีพถือข้างละ ${r}` };
    },
    home_kb_swing: () => {
      const r = isMale
        ? (isPro ? rangeStr(16, 24) : rangeStr(10, 14))
        : (isPro ? rangeStr(12, 16) : rangeStr(6, 10));
      return { short: `เคตเทิลเบล ${r}`, detail: `เลือกเคตเทิลเบล ${r} ที่หนักพอให้ใช้แรงดีดจากสะโพก (ถ้าเบาเกินไปจะเผลอใช้แขนยกแทน)` };
    },
    home_squat: () => {
      const r = isMale
        ? (isPro ? rangeStr(14, 20) : rangeStr(6, 10))
        : (isPro ? rangeStr(8, 14) : rangeStr(4, 6));
      return { short: isPro ? `ถือดัมเบล/เป้ ${r}` : `น้ำหนักตัว (หรือถือ ${r})`, detail: `มือใหม่ใช้แค่น้ำหนักตัวก่อน หากทำ 15 ครั้งสบายๆ ให้ถือดัมเบลหรือเป้ ${r}` };
    },
    home_glute_bridge: () => {
      const r = isMale
        ? (isPro ? rangeStr(12, 20) : rangeStr(5, 8))
        : (isPro ? rangeStr(10, 18) : rangeStr(4, 8));
      return { short: isPro ? `วางหน้าตัก ${r}` : `น้ำหนักตัว (เพิ่มได้ ${r})`, detail: `วางดัมเบล ${r} บนหน้าตักเพื่อเพิ่มแรงบีบก้น` };
    },
    home_band_row: () => ({ short: isPro ? "ยางยืดแรงต้าน กลาง–หนัก (15–25 กก.)" : "ยางยืดแรงต้าน เบา–กลาง (7–15 กก.)", detail: "จับสั้นลงเข้าใกล้ฝ่าเท้าเพื่อเพิ่มความตึงได้ทันทีโดยไม่ต้องเปลี่ยนเส้น" }),
    home_band_chest: () => ({ short: isPro ? "ยางยืดแรงต้าน กลาง–หนัก (15–25 กก.)" : "ยางยืดแรงต้าน เบา–กลาง (7–12 กก.)", detail: "ปรับความตึงโดยทบสายหรือจับให้สั้นลง" }),
    home_band_glute: () => ({ short: isPro ? "Loop Band ระดับ Heavy (15–20 กก.)" : "Loop Band ระดับ Medium (8–12 กก.)", detail: "สวมเหนือเข่า 2 นิ้ว กางเข่าต้านแรงยางตลอดเซ็ต" }),
    home_pullup: () => ({ short: isPro ? "น้ำหนักตัว (+เป้ 5–10 กก.)" : "น้ำหนักตัว (ใช้ยางยืดช่วยพยุงได้)", detail: "มือใหม่ใช้ยางยืดเส้นใหญ่คล้องบาร์รองใต้เข่าช่วยพยุง หรือทำ Negative ลดตัวช้า 4 วิ" }),
    home_upper_chest: () => {
      const r = isMale ? (isPro ? rangeStr(14, 20) : rangeStr(6, 9)) : (isPro ? rangeStr(7, 10) : rangeStr(3, 5));
      return { short: isPro ? `พาดเท้าสูง / ดัมเบล ${r}/ข้าง` : `น้ำหนักตัว / ดัมเบล ${r}/ข้าง`, detail: `หากมีม้านั่งปรับเอียง 30° ใช้ดัมเบลข้างละ ${r} • หากเล่นตัวเปล่าใช้ Decline Push-Up พาดเท้าสูง` };
    },
    home_lower_chest: () => ({ short: isPro ? "น้ำหนักตัว (+เป้ 5–8 กก.)" : "น้ำหนักตัว (วางมือบนโต๊ะ)", detail: "มือใหม่วางมือบนขอบโต๊ะมั่นคง • มืออาชีพทำ Chest Dip โน้มตัวหน้า 20° เพื่อตัดขอบอกล่างชัด" }),
    home_rear_delt: () => {
      const r = isMale ? (isPro ? rangeStr(6, 10) : rangeStr(2, 4)) : (isPro ? rangeStr(3, 5) : rangeStr(1, 2.5));
      return { short: `ดัมเบลเบาข้างละ ${r} / ยางยืด`, detail: `ไหล่หลังเป็นมัดเล็ก ควรใช้น้ำหนักเบาข้างละ ${r} (หรือขวดน้ำ/ยางยืด) เพื่อคุมฟอร์มไม่เหวี่ยงหลัง` };
    },
    home_traps_forearm: () => {
      const r = isMale ? (isPro ? rangeStr(14, 22) : rangeStr(6, 10)) : (isPro ? rangeStr(7, 11) : rangeStr(3, 6));
      return { short: `ดัมเบลข้างละ ${r}`, detail: `Shrug ยักบ่าและ Hammer Curl ใช้ดัมเบลข้างละ ${r} (หรือกระเป๋าเป้ถ่วงน้ำหนัก)` };
    },
    home_calf_raise: () => {
      const r = isMale ? (isPro ? rangeStr(12, 20) : rangeStr(5, 10)) : (isPro ? rangeStr(8, 14) : rangeStr(3, 6));
      return { short: isPro ? `ขาเดียว + ถือ ${r}` : `น้ำหนักตัว (หรือถือ ${r})`, detail: `น่องทนทานสูง! มือใหม่เขย่ง 2 ขาบนขอบบันได • มืออาชีพเขย่งทีละข้างพร้อมถือดัมเบล ${r}` };
    },
    home_oblique_twist: () => {
      const r = isMale ? (isPro ? rangeStr(6, 12) : rangeStr(3, 5)) : (isPro ? rangeStr(4, 8) : rangeStr(2, 4));
      return { short: isPro ? `น้ำหนักตัว / ถือ ${r}` : "น้ำหนักตัว (Side Plank)", detail: `Side Plank ใช้แรงต้านตัวเปล่า • ถ้าทำ Russian Twist ถือดัมเบล 1 ลูกหนัก ${r}` };
    },
    gym_lower_chest_dip: () => {
      const w = isMale ? (isPro ? rangeStr(15, 22.5, true) : rangeStr(7.5, 12.5, true)) : (isPro ? rangeStr(7.5, 12.5, true) : rangeStr(5, 7.5, true));
      return { short: `เคเบิลข้างละ ${w} | บาร์ Dip`, detail: `High-to-Low Cable Fly ตั้งน้ำหนักข้างละ ${w} หรือเล่น Chest Dip โน้มตัวหน้า` };
    },
    gym_leg_curl_calf: () => {
      const lc = isMale ? (isPro ? rangeStr(45, 65, true) : rangeStr(25, 35, true)) : (isPro ? rangeStr(30, 45, true) : rangeStr(15, 25, true));
      const cf = isMale ? (isPro ? rangeStr(55, 85, true) : rangeStr(30, 45, true)) : (isPro ? rangeStr(35, 55, true) : rangeStr(20, 32.5, true));
      return { short: `Leg Curl ${lc} | น่อง ${cf}`, detail: `เครื่อง Leg Curl ตั้งที่ ${lc} และ Calf Raise Machine ตั้งที่ ${cf}` };
    },

    // Gym Barbell, Dumbbell, Cable & Machines
    gym_bench_press: () => {
      const bb = isMale
        ? (isPro ? rangeStr(60, 85, true) : rangeStr(30, 42.5, true))
        : (isPro ? rangeStr(30, 45, true) : rangeStr(15, 22.5, true));
      const db = isMale
        ? (isPro ? rangeStr(20, 30) : rangeStr(8, 12))
        : (isPro ? rangeStr(10, 14) : rangeStr(4, 7));
      return { short: `บาร์เบลรวมแกน ${bb} | ดัมเบล ${db}/ข้าง`, detail: `บาร์เบลโอลิมปิกแกนเปล่าหนัก 20 กก. (บาร์หญิง 15 กก.) → แนะนำรวมแกน ${bb} (หรือใช้ดัมเบลข้างละ ${db})` };
    },
    gym_incline_db_press: () => {
      const db = isMale
        ? (isPro ? rangeStr(18, 26) : rangeStr(7, 11))
        : (isPro ? rangeStr(8, 12) : rangeStr(3.5, 6));
      return { short: `ดัมเบลข้างละ ${db}`, detail: `อกบนจะยกได้เบากว่าอกราบ ~15–20% แนะนำดัมเบลข้างละ ${db}` };
    },
    gym_lat_pulldown: () => {
      const w = isMale
        ? (isPro ? rangeStr(50, 70, true) : rangeStr(25, 35, true))
        : (isPro ? rangeStr(30, 42.5, true) : rangeStr(15, 22.5, true));
      return { short: `น้ำหนักเคเบิล ${w}`, detail: `ตั้งพินน้ำหนักเครื่อง Lat Pulldown ที่ ${w} (ถ้าดึงแล้วตัวโยกเอนหลังแปลว่าหนักไป)` };
    },
    gym_seated_row: () => {
      const w = isMale
        ? (isPro ? rangeStr(50, 70, true) : rangeStr(25, 35, true))
        : (isPro ? rangeStr(27.5, 40, true) : rangeStr(15, 22.5, true));
      return { short: `น้ำหนักเคเบิล ${w}`, detail: `ตั้งน้ำหนักเครื่อง Cable Row ที่ ${w} คุมหลังตรงไม่โยกเอว` };
    },
    gym_squat_legpress: () => {
      const bb = isMale
        ? (isPro ? rangeStr(70, 105, true) : rangeStr(30, 45, true))
        : (isPro ? rangeStr(40, 65, true) : rangeStr(20, 30, true));
      const lp = isMale
        ? (isPro ? rangeStr(100, 150, true) : rangeStr(45, 70, true))
        : (isPro ? rangeStr(65, 100, true) : rangeStr(30, 50, true));
      return { short: `บาร์เบล ${bb} | Leg Press ${lp}`, detail: `Barbell Squat รวมแกน ${bb} (แกนบาร์ 20 กก.) หรือถ้าใช้เครื่อง Leg Press ใส่แผ่นรวม ${lp}` };
    },
    gym_rdl_hipthrust: () => {
      const bb = isMale
        ? (isPro ? rangeStr(70, 110, true) : rangeStr(30, 45, true))
        : (isPro ? rangeStr(50, 85, true) : rangeStr(25, 40, true));
      const db = isMale
        ? (isPro ? rangeStr(18, 26) : rangeStr(8, 12))
        : (isPro ? rangeStr(12, 18) : rangeStr(6, 10));
      return { short: `บาร์เบลรวมแกน ${bb} | ดัมเบล ${db}/ข้าง`, detail: `กล้ามเนื้อก้นแข็งแรงมาก! Hip Thrust/RDL ใช้บาร์เบลรวมแกน ${bb} หรือดัมเบลข้างละ ${db}` };
    },
    gym_cable_fly_shoulder: () => {
      const w = isMale
        ? (isPro ? rangeStr(7.5, 12.5) : rangeStr(2.5, 5))
        : (isPro ? rangeStr(5, 7.5) : rangeStr(2, 3.5));
      return { short: `เคเบิลข้างละ ${w} (Face Pull ×2)`, detail: `Cable Lateral Raise ใช้ข้างละ ${w} • ส่วน Rope Face Pull สองมือใช้ประมาณ 2 เท่า` };
    },
    gym_arms_superset: () => {
      const db = isMale
        ? (isPro ? rangeStr(12, 16) : rangeStr(5, 8))
        : (isPro ? rangeStr(6, 9) : rangeStr(2.5, 4.5));
      const cb = isMale
        ? (isPro ? rangeStr(22.5, 32.5) : rangeStr(10, 15))
        : (isPro ? rangeStr(12.5, 20) : rangeStr(7.5, 12.5));
      return { short: `ดัมเบล ${db}/ข้าง | เคเบิล ${cb}`, detail: `Curl ดัมเบลข้างละ ${db} และ Tricep Pushdown เคเบิลรวม ${cb}` };
    },
    gym_core_cable: () => {
      const w = isMale
        ? (isPro ? rangeStr(27.5, 40) : rangeStr(12.5, 20))
        : (isPro ? rangeStr(17.5, 27.5) : rangeStr(10, 15));
      return { short: isPro ? `เคเบิลท้อง ${w}` : `น้ำหนักตัว / เคเบิล ${w}`, detail: `Cable Crunch ตั้งน้ำหนัก ${w} เน้นม้วนซี่โครงบีบท้องไม่ใช้แขนดึง` };
    }
  };

  if (profiles[ex.id]) {
    return profiles[ex.id]();
  }
  return {
    short: "น้ำหนักตัว (Bodyweight)",
    detail: "ใช้น้ำหนักตัวเป็นแรงต้าน โฟกัสคุมจังหวะช้าๆ และเกร็งกล้ามเนื้อเป้าหมาย"
  };
}

/* ================= HOME EQUIPMENT HELPERS ================= */
function getEffectiveHomeEquipment() {
  const set = new Set(state.homeEquipment || []);
  for (const item of state.customEquipment || []) {
    if (item && item.mapsTo) set.add(item.mapsTo);
  }
  return set;
}

function getOwnedEquipmentSummary() {
  const names = [];
  for (const id of state.homeEquipment || []) {
    const found = HOME_EQUIPMENT_LIST.find((e) => e.id === id);
    if (found) names.push(found.label);
  }
  for (const c of state.customEquipment || []) {
    if (c && c.name) names.push(c.name);
  }
  return names;
}

function resolveHomeSlots(slots, eqSet) {
  const used = new Set();
  const picked = [];
  const choose = (candidates) => {
    for (const id of candidates) {
      if (EXERCISES[id] && !used.has(id)) {
        used.add(id);
        return EXERCISES[id];
      }
    }
    return null;
  };

  for (const slot of slots) {
    let list = [];
    switch (slot) {
      case "chest":
        if (eqSet.has("bench") && eqSet.has("dumbbells")) list.push("home_bench_db_press");
        if (eqSet.has("dumbbells")) list.push("home_db_chest_press");
        if (eqSet.has("bands")) list.push("home_band_chest");
        list.push("home_pushup");
        break;
      case "upper_chest":
        list.push("home_upper_chest", "home_bench_db_press", "home_pushup");
        break;
      case "lower_chest":
        list.push("home_lower_chest", "home_pushup");
        break;
      case "rear_delt":
        list.push("home_rear_delt", "home_superman");
        break;
      case "traps_forearm":
        list.push("home_traps_forearm", "home_db_bicep_tricep");
        break;
      case "calves":
        list.push("home_calf_raise");
        break;
      case "obliques":
        list.push("home_oblique_twist", "home_bicycle_crunch");
        break;
      case "back":
        if (eqSet.has("pullup_bar")) list.push("home_pullup");
        if (eqSet.has("dumbbells")) list.push("home_row");
        if (eqSet.has("bands")) list.push("home_band_row");
        list.push("home_row", "home_superman");
        break;
      case "back2":
        if (eqSet.has("bands")) list.push("home_band_row");
        if (eqSet.has("dumbbells")) list.push("home_row");
        list.push("home_superman", "home_row");
        break;
      case "squat":
        if (eqSet.has("dumbbells") || eqSet.has("kettlebell")) list.push("home_db_goblet_squat");
        list.push("home_squat");
        break;
      case "lunge":
        if (eqSet.has("bench")) list.push("home_bulgarian_bench");
        list.push("home_lunge", "home_squat");
        break;
      case "hinge":
        if (eqSet.has("kettlebell")) list.push("home_kb_swing");
        if (eqSet.has("dumbbells")) list.push("home_rdl");
        if (eqSet.has("bands")) list.push("home_band_glute");
        list.push("home_rdl", "home_glute_bridge");
        break;
      case "glute":
        if (eqSet.has("bands")) list.push("home_band_glute");
        if (eqSet.has("kettlebell")) list.push("home_kb_swing");
        list.push("home_glute_bridge", "home_rdl");
        break;
      case "shoulder":
        list.push("home_shoulder_press", "home_lateral_raise");
        break;
      case "lateral":
        list.push("home_lateral_raise", "home_shoulder_press");
        break;
      case "arms":
        if (eqSet.has("dumbbells")) list.push("home_db_bicep_tricep");
        list.push("home_tricep_dip");
        break;
      case "core":
        if (eqSet.has("pullup_bar")) list.push("home_hanging_leg_raise");
        if (eqSet.has("ab_wheel")) list.push("home_ab_wheel");
        list.push("home_plank", "home_bicycle_crunch");
        break;
      case "core2":
        if (eqSet.has("ab_wheel")) list.push("home_ab_wheel");
        list.push("home_bicycle_crunch", "home_plank");
        if (eqSet.has("pullup_bar")) list.push("home_hanging_leg_raise");
        break;
      case "cardio":
        if (eqSet.has("treadmill")) list.push("home_cardio_machine");
        if (eqSet.has("kettlebell")) list.push("home_kb_swing");
        if (eqSet.has("ab_wheel")) list.push("home_ab_wheel");
        list.push("home_burpee", "home_mountain_climber");
        break;
      case "cardio2":
        if (eqSet.has("treadmill")) list.push("home_cardio_machine");
        list.push("home_mountain_climber", "home_burpee");
        break;
      case "recovery":
        if (eqSet.has("treadmill")) list.push("home_cardio_machine");
        list.push("home_superman");
        break;
      default:
        if (EXERCISES[slot]) list.push(slot);
    }
    const found = choose(list);
    if (found) picked.push(found);
  }
  return picked;
}

/* ================= DYNAMIC 7-DAY WORKOUT GENERATOR ================= */
function generateWeeklyWorkouts() {
  const isHome = state.location === "home";
  const isBusy = state.lifestyle === "busy";
  const isPro = state.level === "pro";
  const isFemaleGlute = state.gender === "female" && (state.physique === "athletic" || state.physique === "muscular");
  const isFatLoss = state.goal === "lose_fat" || state.physique === "lean";
  const eqSet = getEffectiveHomeEquipment();
  const unmappedCustom = (state.customEquipment || []).filter((c) => !c.mapsTo).map((c) => c.name);
  const customNote = unmappedCustom.length
    ? ` • เสริมได้: ใช้ ${unmappedCustom.join(", ")} เพิ่มช่วงวอร์มหรือคูลดาวน์ 10–15 นาที`
    : "";

  const dayNames = ["จันทร์", "อังคาร", "พุธ", "พฤหัสฯ", "ศุกร์", "เสาร์", "อาทิตย์"];

  // Helper to get exercise list
  const ex = (ids) => ids.map((id) => EXERCISES[id]).filter(Boolean);
  const homeEx = (slots) => resolveHomeSlots(slots, eqSet);

  if (isBusy) {
    // BUSY SCHEDULE: 4 efficient days (Mon, Tue, Thu, Sat) + 3 active rest/recovery days (20-35 min)
    if (isHome) {
      return [
        {
          day: dayNames[0], shortFocus: "ช่วงบน (อกกลาง-หลัง-ไหล่)", isRest: false,
          title: "Upper Body A — อกกลาง ปีกหลัง ไหล่หน้า & ท้องบน",
          duration: isPro ? "32 นาที" : "26 นาที",
          estBurn: isPro ? "250–300 kcal" : "190–230 kcal",
          warmup: `หมุนหัวไหล่ 30 วิ + แกว่งแขนเปิดอก 30 วิ + Arm Circles 1 นาที${customNote}`,
          exercises: homeEx(["chest", "back", "shoulder", "rear_delt", "core"])
        },
        {
          day: dayNames[1], shortFocus: "ช่วงล่าง + ก้น + น่อง", isRest: false,
          title: isFemaleGlute ? "Glute, Legs & Calves (ปั้นก้น-ขาเรียว-น่อง)" : "Lower Body Complete (ต้นขาหน้า-หลัง-ก้น-น่อง)",
          duration: isPro ? "32 นาที" : "26 นาที",
          estBurn: isPro ? "270–330 kcal" : "210–260 kcal",
          warmup: `หมุนสะโพก 1 นาที + Bodyweight Squat เบาๆ 15 ครั้ง${customNote}`,
          exercises: homeEx(["squat", "hinge", "lunge", "glute", "calves"])
        },
        {
          day: dayNames[2], shortFocus: "พักฟื้น / หลังบน", isRest: true,
          title: "Active Recovery (ฟื้นฟูกล้ามเนื้อ & แก้หลังค่อม)",
          duration: "15–20 นาที",
          estBurn: "100–140 kcal",
          warmup: eqSet.has("treadmill")
            ? "ใช้เครื่องคาร์ดิโอที่บ้านเดินเบาๆ/ปั่นช้าๆ โซน 2 ประมาณ 15–20 นาที ช่วยฟื้นฟูกล้ามเนื้อ"
            : "เดินเร็วหลังเลิกงาน 6,000–8,000 ก้าว หรือยืดเหยียดคลายออฟฟิศซินโดรม 10 นาที",
          exercises: homeEx(["recovery"])
        },
        {
          day: dayNames[3], shortFocus: "อกบน-ล่าง + ไหล่-แขน-เอว", isRest: false,
          title: "Upper Body B — อกบน อกล่าง ไหล่ข้าง บ่า-แขน & เอวข้าง",
          duration: isPro ? "32 นาที" : "26 นาที",
          estBurn: "230–290 kcal",
          warmup: `ย่ำเท้าอยู่กับที่ 1 นาที + หมุนไหล่และข้อมือ 1 นาที${customNote}`,
          exercises: homeEx(["upper_chest", "lower_chest", "lateral", "traps_forearm", "obliques"])
        },
        {
          day: dayNames[4], shortFocus: "พักกล้ามเนื้อ", isRest: true,
          title: "Rest Day (พักให้กล้ามเนื้อเติบโต)",
          duration: "พักผ่อน",
          estBurn: "เดินระหว่างวันตามปกติ",
          warmup: "โฟกัสการนอนหลับ 7–8 ชม. และกินโปรตีนให้ถึงเป้าเท่าวันฝึก",
          exercises: []
        },
        {
          day: dayNames[5], shortFocus: "เต็มตัว + ท้องล่าง/HIIT", isRest: false,
          title: "Weekend Full Body & Core Complete (เก็บครบทุกส่วน)",
          duration: isPro ? "35 นาที" : "30 นาที",
          estBurn: "280–350 kcal",
          warmup: `World's Greatest Stretch ข้างละ 5 ครั้ง + หมุนข้อต่อทั่วตัว 3 นาที${customNote}`,
          exercises: homeEx(["squat", "back2", "arms", "cardio", "core2"])
        },
        {
          day: dayNames[6], shortFocus: "พัก & เตรียมสัปดาห์", isRest: true,
          title: "Full Rest & Weekly Prep",
          duration: "พักผ่อน",
          estBurn: "ยืดเหยียด 10 นาที",
          warmup: "ชั่งน้ำหนักตอนเช้าวันอาทิตย์หลังเข้าห้องน้ำ บันทึกในแท็บผลลัพธ์ และวางแผนอาหารสัปดาห์ถัดไป",
          exercises: []
        }
      ];
    } else {
      // BUSY + GYM (4 efficient compound days covering all 20 sub-regions)
      return [
        {
          day: dayNames[0], shortFocus: "อกกลาง-ล่าง + หลัง + ไหล่", isRest: false,
          title: "Upper Body A — อกกลาง อกล่าง ปีกหลัง ไหล่ 3 ด้าน",
          duration: isPro ? "42 นาที" : "36 นาที",
          estBurn: "280–350 kcal",
          warmup: "หมุนไหล่ด้วยยางยืด/ดัมเบลเบา 2 นาที + วอร์มเซ็ตแรก 50% น้ำหนักจริง",
          exercises: ex(["gym_bench_press", "gym_lower_chest_dip", "gym_lat_pulldown", "gym_cable_fly_shoulder", "gym_arms_superset"])
        },
        {
          day: dayNames[1], shortFocus: "ขา + ก้น + น่อง + ท้อง", isRest: false,
          title: isFemaleGlute ? "Glute, Legs & Calves (เน้นก้น-ขา-น่อง)" : "Lower Body Complete (ขาหน้า-หลัง-ก้น-น่อง-ท้อง)",
          duration: isPro ? "42 นาที" : "36 นาที",
          estBurn: "310–390 kcal",
          warmup: "เดินบนลู่วิ่ง 3 นาที + Dynamic Leg Swings ข้างละ 10 ครั้ง",
          exercises: ex(["gym_squat_legpress", "gym_rdl_hipthrust", "gym_leg_curl_calf", "gym_core_cable"])
        },
        {
          day: dayNames[2], shortFocus: "พักฟื้น", isRest: true,
          title: "Active Recovery (วันพักฟื้น)",
          duration: "เดิน 7,000 ก้าว",
          estBurn: "120–160 kcal",
          warmup: "พักจากยิม ให้ระบบประสาทและกล้ามเนื้อฟื้นตัวเต็มที่",
          exercises: []
        },
        {
          day: dayNames[3], shortFocus: "อกบน + หลังหนา + เดินชัน", isRest: false,
          title: "Upper Body B — อกบน หลังกลาง ไหล่หลัง & เบิร์นไขมัน",
          duration: isPro ? "42 นาที" : "36 นาที",
          estBurn: "290–360 kcal",
          warmup: "แกว่งแขน + วอร์มเคเบิลน้ำหนักเบา 15 ครั้ง",
          exercises: ex(["gym_incline_db_press", "gym_seated_row", "gym_cable_fly_shoulder", "home_oblique_twist", "gym_incline_walk"])
        },
        {
          day: dayNames[4], shortFocus: "พักกล้ามเนื้อ", isRest: true,
          title: "Rest Day (พักกล้ามเนื้อ)",
          duration: "พักผ่อน",
          estBurn: "คุมอาหารตามเป้า",
          warmup: "ดื่มน้ำให้ครบเป้าและนอนหลับพักผ่อนให้เพียงพอ",
          exercises: []
        },
        {
          day: dayNames[5], shortFocus: "Full Body ยิม", isRest: false,
          title: "Saturday Total Body & Core (จัดเต็มครบทุกมัด)",
          duration: isPro ? "45 นาที" : "40 นาที",
          estBurn: "340–420 kcal",
          warmup: "เดินชันเบาๆ 4 นาที + ยืดสะโพกและหัวไหล่",
          exercises: ex(["gym_squat_legpress", "gym_bench_press", "gym_lat_pulldown", "gym_rdl_hipthrust", "gym_core_cable"])
        },
        {
          day: dayNames[6], shortFocus: "พักผ่อน", isRest: true,
          title: "Sunday Recovery",
          duration: "พักผ่อน",
          estBurn: "ยืดเหยียดเบาๆ",
          warmup: "เช็คอินน้ำหนักประจำสัปดาห์ เตรียมพร้อมลุยสัปดาห์ใหม่",
          exercises: []
        }
      ];
    }
  } else {
    // FLEXIBLE SCHEDULE: 5 dedicated split days (50-65 min) hitting 100% of all 20 sub-regions
    if (isHome) {
      return [
        {
          day: dayNames[0], shortFocus: "Push (อกบน-กลาง-ล่าง-ไหล่)", isRest: false,
          title: "Push Complete — อกบน อกกลาง อกล่าง ไหล่ & หลังแขน",
          duration: isPro ? "52 นาที" : "45 นาที",
          estBurn: "320–390 kcal",
          warmup: `หมุนไหล่ วิดพื้นช้าๆ กับผนัง 15 ครั้ง ยืดข้อมือ 3 นาที${customNote}`,
          exercises: homeEx(["chest", "upper_chest", "lower_chest", "shoulder", "lateral", "arms"])
        },
        {
          day: dayNames[1], shortFocus: "ขา + ก้น + น่อง", isRest: false,
          title: "Lower Body Complete — ต้นขาหน้า-หลัง ก้น & น่อง",
          duration: isPro ? "55 นาที" : "45 นาที",
          estBurn: "360–440 kcal",
          warmup: `เดินย่ำอยู่กับที่ 2 นาที + สควอทช้าๆ 15 ครั้ง + เปิดสะโพก${customNote}`,
          exercises: homeEx(["squat", "hinge", "lunge", "glute", "calves"])
        },
        {
          day: dayNames[2], shortFocus: "Pull (หลัง 4 ส่วน + แขน)", isRest: false,
          title: "Pull Complete — ปีกหลัง หลังกลาง ไหล่หลัง บ่า & ท่อนแขน",
          duration: isPro ? "50 นาที" : "45 นาที",
          estBurn: "300–360 kcal",
          warmup: `ยืดสะบัก Cat-Cow 10 ครั้ง + หมุนหัวไหล่ไปด้านหลัง${customNote}`,
          exercises: homeEx(["back", "back2", "rear_delt", "traps_forearm", "core"])
        },
        {
          day: dayNames[3], shortFocus: "พักฟื้น & เดิน", isRest: true,
          title: "Active Recovery (เดินชัน / โยคะยืดกล้ามเนื้อ)",
          duration: "25–30 นาที",
          estBurn: "150–200 kcal",
          warmup: eqSet.has("treadmill")
            ? "ใช้เครื่องคาร์ดิโอที่บ้านเดินชันหรือปั่นโซน 2 สบายๆ 25 นาที"
            : "เดินเร็วรับแสงแดด 30 นาที หรือโฟมโรลเลอร์คลายกล้ามเนื้อขาและหลัง",
          exercises: eqSet.has("treadmill") ? homeEx(["cardio"]) : []
        },
        {
          day: dayNames[4], shortFocus: "HIIT & หน้าท้อง 3 ส่วน", isRest: false,
          title: "Conditioning & Abs Complete — ท้องบน ท้องล่าง เอวข้าง & เบิร์น",
          duration: isPro ? "45 นาที" : "35 นาที",
          estBurn: "360–450 kcal",
          warmup: `Jumping Jacks 1 นาที + High Knees เบาๆ 1 นาที${customNote}`,
          exercises: homeEx(["cardio", "cardio2", "core", "core2", "obliques"])
        },
        {
          day: dayNames[5], shortFocus: isFemaleGlute ? "ปั้นก้น + ไหล่รอบ 2" : "Full Body ปั้นทรง", isRest: false,
          title: isFemaleGlute ? "Glute, Hourglass & Upper Sculpt" : "Athletic Full Body Volume",
          duration: isPro ? "55 นาที" : "45 นาที",
          estBurn: "340–420 kcal",
          warmup: `วอร์มอัพข้อต่อทั่วร่าง 5 นาที${customNote}`,
          exercises: isFemaleGlute
            ? homeEx(["glute", "lunge", "hinge", "calves", "lateral", "obliques"])
            : homeEx(["squat", "upper_chest", "back", "rear_delt", "arms"])
        },
        {
          day: dayNames[6], shortFocus: "พักผ่อนเต็มที่", isRest: true,
          title: "Complete Rest Day",
          duration: "พักผ่อน",
          estBurn: "ฟื้นฟู 100%",
          warmup: "กล้ามเนื้อเติบโตตอนพักผ่อน! นอนให้ครบ 7–8 ชม. และอัปเดตน้ำหนักในแท็บผลลัพธ์",
          exercises: []
        }
      ];
    } else {
      // FLEXIBLE + GYM: Complete 5-day Split covering all 20 sub-regions
      return [
        {
          day: dayNames[0], shortFocus: "Push (อกบน-กลาง-ล่าง)", isRest: false,
          title: "Push Complete — อกกลาง อกบน อกล่าง ไหล่ & หลังแขน",
          duration: isPro ? "65 นาที" : "55 นาที",
          estBurn: "370–450 kcal",
          warmup: "ลู่วิ่งเบาๆ 5 นาที + หมุนข้อไหล่เคเบิลน้ำหนักเบา 2 เซ็ต",
          exercises: ex(["gym_bench_press", "gym_incline_db_press", "gym_lower_chest_dip", "gym_cable_fly_shoulder", "gym_arms_superset"])
        },
        {
          day: dayNames[1], shortFocus: "Pull (หลัง 4 ส่วน + แขน)", isRest: false,
          title: "Pull Complete — ปีกหลัง หลังกลาง ไหล่หลัง บ่า & แขนหน้า",
          duration: isPro ? "60 นาที" : "50 นาที",
          estBurn: "350–430 kcal",
          warmup: "Rowing Machine หรือเดินเบา 5 นาที + Face Pull น้ำหนักเบา 15 ครั้ง",
          exercises: ex(["gym_lat_pulldown", "gym_seated_row", "gym_cable_fly_shoulder", "gym_arms_superset", "gym_incline_walk"])
        },
        {
          day: dayNames[2], shortFocus: "Legs + ก้น + น่อง", isRest: false,
          title: "Leg, Glute & Calf Power — ขาหน้า ขาหลัง ก้น & น่องครบ",
          duration: isPro ? "65 นาที" : "55 นาที",
          estBurn: "420–520 kcal",
          warmup: "ปั่นจักรยานเบา 5 นาที + ยืดสะโพกและข้อเท้า + วอร์มสควอทบาร์เปล่า",
          exercises: ex(["gym_squat_legpress", "gym_rdl_hipthrust", "gym_leg_curl_calf", "gym_core_cable", "home_oblique_twist"])
        },
        {
          day: dayNames[3], shortFocus: "พักฟื้น / Zone 2", isRest: true,
          title: "Active Recovery & Mobility",
          duration: "25–30 นาที",
          estBurn: "180–230 kcal",
          warmup: "เดินชันเบาๆ โซน 2 หรือพักอยู่บ้านยืดเหยียดคลายกล้ามเนื้อ",
          exercises: isFatLoss ? ex(["gym_incline_walk"]) : []
        },
        {
          day: dayNames[4], shortFocus: "Upper เก็บรายละเอียด", isRest: false,
          title: "Upper Hypertrophy — เก็บงานอกบน-ล่าง หลัง ไหล่ 3 ด้าน",
          duration: isPro ? "60 นาที" : "50 นาที",
          estBurn: "350–430 kcal",
          warmup: "วอร์มไหล่ 3 นาที + วอร์มเซ็ตแรก 50%",
          exercises: ex(["gym_incline_db_press", "gym_lower_chest_dip", "gym_lat_pulldown", "gym_seated_row", "gym_cable_fly_shoulder"])
        },
        {
          day: dayNames[5], shortFocus: isFemaleGlute ? "Glute & น่อง รอบ 2" : "Lower & ท้องครบส่วน", isRest: false,
          title: isFemaleGlute ? "Glute, Hamstrings, Calves & Abs" : "Lower Conditioning, Calves & Core",
          duration: isPro ? "60 นาที" : "50 นาที",
          estBurn: "400–490 kcal",
          warmup: "เดินวอร์ม 5 นาที + Glute Activation 15 ครั้ง",
          exercises: ex(["gym_rdl_hipthrust", "gym_squat_legpress", "gym_leg_curl_calf", "gym_core_cable", "gym_incline_walk"])
        },
        {
          day: dayNames[6], shortFocus: "พักผ่อน", isRest: true,
          title: "Sunday Full Recovery",
          duration: "พักผ่อน",
          estBurn: "ฟื้นฟูร่างกาย",
          warmup: "พักเต็มที่ กินโปรตีนครบ และบันทึกความคืบหน้าประจำสัปดาห์",
          exercises: []
        }
      ];
    }
  }
}

/* ================= RENDERING FUNCTIONS ================= */
function renderAll() {
  const plan = calculatePlan();
  renderSummaryStrip(plan);
  renderPhysiqueCards();
  renderHomeEquipmentUI();
  syncPlannerInputs();
  renderBmiCard(plan);
  renderBlueprintBanner(plan);
  renderDailyScheduleTab(plan);
  renderWorkoutTab(plan);
  renderNutritionTab(plan);
  renderTimelineTab(plan);
  updateTopbarPill(plan);
  saveState();
}

function toggleHomeEquipment(eqId) {
  const arr = state.homeEquipment || [];
  if (arr.includes(eqId)) {
    state.homeEquipment = arr.filter((x) => x !== eqId);
  } else {
    state.homeEquipment = [...arr, eqId];
  }
  const found = HOME_EQUIPMENT_LIST.find((e) => e.id === eqId);
  renderAll();
  if (found) {
    showToast(
      state.homeEquipment.includes(eqId)
        ? `เพิ่ม "${found.label}" แล้ว — ปรับท่าออกกำลังกายให้ทันที!`
        : `นำ "${found.label}" ออกแล้ว`
    );
  }
}

function renderHomeEquipmentUI() {
  const isHome = state.location === "home";
  const eqArr = state.homeEquipment || [];
  const customArr = state.customEquipment || [];

  // 1. Compact selector on Tab 1 (Planner)
  const hintEl = document.getElementById("plannerEqHint");
  if (hintEl) {
    hintEl.classList.toggle("hidden", !isHome);
    if (isHome) {
      hintEl.innerHTML = `
        <div class="planner-eq-title">
          <span>🧰 มีอุปกรณ์อะไรที่บ้านบ้าง? (เลือกได้หลายอย่าง หรือเว้นว่างเพื่อเล่นตัวเปล่า)</span>
        </div>
        <div class="equipment-chips" style="margin-bottom:0;">
          ${HOME_EQUIPMENT_LIST.map((eq) => `
            <button type="button" class="eq-chip eq-chip--sm ${eqArr.includes(eq.id) ? "active" : ""}" data-eq-toggle="${eq.id}">
              <span>${eq.icon}</span><span>${eq.label}</span>
            </button>
          `).join("")}
        </div>
      `;
      hintEl.querySelectorAll("[data-eq-toggle]").forEach((b) => {
        b.addEventListener("click", () => toggleHomeEquipment(b.dataset.eqToggle));
      });
    }
  }

  // 2. Full panel on Tab 2 (Workout)
  const panelEl = document.getElementById("homeEquipmentPanel");
  if (panelEl) {
    panelEl.classList.toggle("hidden", !isHome);
    if (isHome) {
      const chipsWrap = document.getElementById("homeEquipmentChips");
      chipsWrap.innerHTML = HOME_EQUIPMENT_LIST.map((eq) => `
        <button type="button" class="eq-chip ${eqArr.includes(eq.id) ? "active" : ""}" data-eq-toggle="${eq.id}">
          <span>${eq.icon}</span>
          <span>${eq.label}</span>
          ${eqArr.includes(eq.id) ? "<span>✓</span>" : ""}
        </button>
      `).join("");

      chipsWrap.querySelectorAll("[data-eq-toggle]").forEach((b) => {
        b.addEventListener("click", () => toggleHomeEquipment(b.dataset.eqToggle));
      });

      const customWrap = document.getElementById("customEquipmentList");
      const plan = calculatePlan();
      const isMale = state.gender === "male";
      const isPro = state.level === "pro";
      const dbSuggest = isMale
        ? (isPro ? "ดัมเบลปรับน้ำหนัก ข้างละ 5–25 กก." : "ดัมเบลปรับน้ำหนัก ข้างละ 2–12 กก.")
        : (isPro ? "ดัมเบลปรับน้ำหนัก ข้างละ 3–15 กก." : "ดัมเบลปรับน้ำหนัก ข้างละ 1.5–8 กก.");
      const kbSuggest = isMale ? (isPro ? "16–24 กก." : "10–14 กก.") : (isPro ? "12–16 กก." : "6–10 กก.");
      const hasWeights = eqArr.includes("dumbbells") || eqArr.includes("kettlebell") || customArr.some((c) => c.mapsTo === "dumbbells" || c.mapsTo === "kettlebell");

      customWrap.innerHTML = customArr.map((c, idx) => {
        const mapped = HOME_EQUIPMENT_LIST.find((e) => e.id === c.mapsTo);
        const mappedLabel = mapped ? ` → ใช้ชุดท่า ${mapped.label}` : " → แนะนำเสริมในวอร์ม/คาร์ดิโอ";
        return `
          <span class="custom-eq-tag">
            <span>✨ ${escapeHtml(c.name)}</span>
            <small style="opacity:0.75;font-weight:500;">${mappedLabel}</small>
            <button type="button" class="custom-eq-remove" data-remove-custom-eq="${idx}" title="ลบ">✕</button>
          </span>
        `;
      }).join("") + (hasWeights
        ? `<div class="eq-weight-guide" style="width:100%;">⚖️ <strong>น้ำหนักอุปกรณ์ที่เหมาะกับคุณ (${isMale ? "ชาย" : "หญิง"} ${plan.weight} กก. • ${isPro ? "มืออาชีพ" : "มือใหม่"}):</strong> ${dbSuggest} • เคตเทิลเบล ${kbSuggest} (ดูน้ำหนักแนะนำเฉพาะแต่ละท่าได้ในการ์ดด้านล่างครับ)</div>`
        : "");

      customWrap.querySelectorAll("[data-remove-custom-eq]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.dataset.removeCustomEq);
          state.customEquipment.splice(idx, 1);
          renderAll();
          showToast("ลบอุปกรณ์ที่เพิ่มไว้แล้ว");
        });
      });
    }
  }
}

function updateTopbarPill(plan) {
  const locText = state.location === "home" ? "ที่บ้าน" : "ที่ยิม";
  const lvlText = state.level === "beginner" ? "มือใหม่" : "มืออาชีพ";
  const el = document.getElementById("topbarSummaryText");
  if (el) el.textContent = `${plan.physique.name.split(" ")[0]} • ${locText} • ${lvlText}`;
}

function renderSummaryStrip(plan) {
  document.getElementById("kpiCalories").textContent = formatNum(plan.targetCalories);
  const sign = plan.actualDelta >= 0 ? "+" : "";
  const calAdj = Number(state.calorieCalibration) || 0;
  const calAdjTxt = calAdj !== 0 ? ` • ปรับจูนจริง ${calAdj > 0 ? "+" : ""}${calAdj}` : "";
  document.getElementById("kpiCalorieNote").textContent =
    `BMR ${formatNum(plan.bmr)} • TDEE ${formatNum(plan.tdee)} (${sign}${plan.actualDelta} kcal${calAdjTxt})`;

  document.getElementById("kpiProtein").textContent = formatNum(plan.proteinG);
  document.getElementById("kpiMacrosSub").textContent =
    `คาร์บ ${plan.carbsG}g • ไขมัน ${plan.fatG}g`;

  document.getElementById("kpiSchedule").textContent = `${plan.daysPerWeek} วัน`;
  document.getElementById("kpiDurationPerDay").textContent = `× ${plan.durationLabel}`;
  const ownedNames = getOwnedEquipmentSummary();
  const eqSummaryText = state.location === "home"
    ? (ownedNames.length ? `ที่บ้าน (${ownedNames.slice(0, 2).join(", ")}${ownedNames.length > 2 ? ` +${ownedNames.length - 2}` : ""})` : "ที่บ้าน (Bodyweight)")
    : "ที่ยิม";
  document.getElementById("kpiPlaceLevel").textContent =
    `${eqSummaryText} • ${state.level === "beginner" ? "ฉบับมือใหม่" : "ฉบับมืออาชีพ"}`;

  document.getElementById("kpiWeeks").textContent = plan.weeks;
  const deltaText = Math.abs(plan.deltaKg) < 0.5
    ? "ปั้นหุ่นเฟิร์ม + ลดไขมันสะสม"
    : `เป้าหมาย ${plan.deltaKg > 0 ? "+" : ""}${plan.deltaKg} กก. (${plan.goalMeta.short})`;
  document.getElementById("kpiGoalDelta").textContent = deltaText;
}

function renderPhysiqueCards() {
  const grid = document.getElementById("physiqueGrid");
  const list = PHYSIQUES[state.gender] || PHYSIQUES.male;
  grid.innerHTML = list.map((p) => {
    const active = state.physique === p.id ? "active" : "";
    return `
      <button type="button" class="physique-card ${active}" data-physique="${p.id}">
        <span class="physique-check">✓</span>
        <div class="physique-svg-box">${p.svg}</div>
        <div>
          <div class="physique-title">${p.name}</div>
          <div class="physique-sub">${p.desc}</div>
        </div>
        <div class="physique-tags">
          ${p.tags.map((t) => `<span class="physique-tag">${t}</span>`).join("")}
        </div>
      </button>
    `;
  }).join("");

  grid.querySelectorAll(".physique-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.physique;
      state.physique = id;
      const picked = list.find((item) => item.id === id);
      if (picked && picked.defaultGoal) {
        state.goal = picked.defaultGoal;
      }
      showToast(`เลือกหุ่นเป้าหมาย: ${picked.name}`);
      renderAll();
    });
  });
}

function syncPlannerInputs() {
  // Gender
  document.querySelectorAll("#genderToggle .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.gender === state.gender);
  });
  // Goal
  document.querySelectorAll("#goalChoices .choice-card").forEach((b) => {
    b.classList.toggle("active", b.dataset.goal === state.goal);
  });
  // Lifestyle
  document.querySelectorAll("#lifestyleChoices .choice-card").forEach((b) => {
    b.classList.toggle("active", b.dataset.lifestyle === state.lifestyle);
  });
  // Location
  document.querySelectorAll("#locationChoices .choice-card").forEach((b) => {
    b.classList.toggle("active", b.dataset.location === state.location);
  });
  // Level
  document.querySelectorAll("#levelChoices .choice-card").forEach((b) => {
    b.classList.toggle("active", b.dataset.level === state.level);
  });

  // Numeric fields (only update if not actively focused)
  setValIfNotFocused("inputAge", state.age);
  setValIfNotFocused("inputHeight", state.height);
  setValIfNotFocused("inputWeight", state.weight);
  setValIfNotFocused("inputTargetWeight", state.targetWeight);
  document.getElementById("inputActivity").value = String(state.activity);

  // Sync quick switches in workout & nutrition tabs
  document.querySelectorAll("#quickLocationSwitch .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.val === state.location);
  });
  document.querySelectorAll("#quickLevelSwitch .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.val === state.level);
  });
  document.querySelectorAll("#quickLifestyleSwitch .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.val === state.lifestyle);
  });
  document.querySelectorAll("#mealModeSwitch .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === state.mealMode);
  });
  document.querySelectorAll("#canteenStyleSwitch .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.style === (state.canteenStyle || "tray"));
  });
}

function renderBmiCard(plan) {
  document.getElementById("bmiValue").textContent = plan.bmi.toFixed(1);
  const tag = document.getElementById("bmiLabel");
  tag.textContent = plan.bmiLabel;
  tag.style.color = plan.bmiColor;
  tag.style.background = `${plan.bmiColor}18`;
  document.getElementById("idealWeightRange").textContent = `${plan.idealMin} – ${plan.idealMax} กก.`;

  // Piecewise linear mapping matching CSS zones: <18.5 (0-18%), 18.5-23 (18-46%), 23-25 (46-68%), 25+ (68-100%)
  const b = plan.bmi;
  let pct;
  if (b < 18.5) {
    pct = 3 + clamp((b - 14) / 4.5, 0, 1) * 15;
  } else if (b < 23.0) {
    pct = 18 + ((b - 18.5) / 4.5) * 28;
  } else if (b < 25.0) {
    pct = 46 + ((b - 23.0) / 2.0) * 22;
  } else {
    pct = 68 + clamp((b - 25.0) / 10.0, 0, 1) * 29;
  }
  document.getElementById("bmiMarker").style.left = `${pct.toFixed(1)}%`;
}

function formatPhysiqueLabel(name) {
  return name.startsWith("หุ่น") ? name : `หุ่น${name}`;
}

function renderBlueprintBanner(plan) {
  const lifeTxt = state.lifestyle === "busy" ? "คนทำงานเวลาน้อย" : "คนมีเวลาจัดเต็ม";
  const locTxt = state.location === "home" ? "ที่บ้าน" : "ที่ยิม";
  const lvlTxt = state.level === "beginner" ? "ฉบับมือใหม่" : "ฉบับมืออาชีพ";

  document.getElementById("blueprintTitle").textContent =
    `แผน${plan.goalMeta.name}สู่${formatPhysiqueLabel(plan.physique.name)} (${lifeTxt} • ${locTxt} • ${lvlTxt})`;
  document.getElementById("blueprintDesc").textContent =
    `ฝึก ${plan.daysPerWeek} วัน/สัปดาห์ ครั้งละ ${plan.durationLabel} | คุมพลังงาน ${formatNum(plan.targetCalories)} kcal/วัน (โปรตีน ${plan.proteinG}g) | คาดว่าจะเห็นผลชัดเจนตามเป้าหมายใน ~${plan.weeks} สัปดาห์`;
}

/* ================= 7-DAY REAL-CALENDAR DAILY ROUTINE ENGINE ================= */
const THAI_DAYS_SHORT = ["จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส.", "อา."];
const THAI_DAYS_FULL = ["จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์", "อาทิตย์"];
const THAI_MONTHS_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const THAI_MONTHS_FULL = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];

function toLocalIsoDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getRealWeekDates(weekOffset = 0) {
  const now = new Date();
  const dow = now.getDay(); // 0=Sun, 1=Mon..6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMon + weekOffset * 7);

  const week = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    week.push({
      dayIdx: i, // 0=Mon..6=Sun
      iso: toLocalIsoDate(d),
      dateNum: d.getDate(),
      monthIdx: d.getMonth(),
      yearTh: d.getFullYear() + 543,
      dowShort: THAI_DAYS_SHORT[i],
      dowFull: THAI_DAYS_FULL[i],
      monthShort: THAI_MONTHS_SHORT[d.getMonth()],
      monthFull: THAI_MONTHS_FULL[d.getMonth()]
    });
  }
  return week;
}

const DEFAULT_CUSTOM_TIME = {
  wake: "07:00",
  lunch: "12:00",
  workEnd: "18:00",
  workout: "19:00",
  sleep: "23:00"
};

function parseTimeToMin(hhmm, fallbackMin = 420) {
  if (!hhmm || !hhmm.includes(":")) return fallbackMin;
  const [h, m] = hhmm.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return fallbackMin;
  return clamp(h * 60 + m, 0, 1439);
}

function minToHHMM(totalMin) {
  const wrapped = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  const h = String(Math.floor(wrapped / 60)).padStart(2, "0");
  const m = String(wrapped % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function getCustomTimeForDate(isoStr) {
  return {
    ...DEFAULT_CUSTOM_TIME,
    ...((state.customTimes && state.customTimes[isoStr]) || {})
  };
}

function getShiftForDate(isoStr, dayIdx) {
  if (state.dayShifts && state.dayShifts[isoStr]) {
    return state.dayShifts[isoStr];
  }
  return dayIdx >= 5 ? "dayoff" : "normal";
}

function updateLiveClockBanner() {
  const el = document.getElementById("dailyLiveClockText");
  if (!el) return;
  const now = new Date();
  const dowIdx = now.getDay() === 0 ? 6 : now.getDay() - 1;
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  el.textContent = `วันนี้: วัน${THAI_DAYS_FULL[dowIdx]}ที่ ${now.getDate()} ${THAI_MONTHS_FULL[now.getMonth()]} ${now.getFullYear() + 543} • เวลาปัจจุบัน ${hh}:${mm} น. (เลือกโหมดเลิก 17:00 / OT 20:00 / กำหนดเวลาเองรายวันได้)`;
}

/* ================= SHARED 5-MEAL RESOLVER (SINGLE SOURCE OF TRUTH) ================= */
function getResolvedDaily5Meals(plan, dayOffset = 0, useExactToday = true) {
  const modePool = MEALS_DB[state.mealMode] || MEALS_DB.busy;
  const slots = [
    { key: "breakfast", label: "มื้อเช้า (07:00 – 09:00)", icon: "🌅", slotClass: "", repeatTag: "✅ กินซ้ำทุกวันได้", repeatBadgeClass: "badge--emerald" },
    { key: "lunch", label: "มื้อเที่ยง (12:00 – 13:30)", icon: "☀️", slotClass: "", repeatTag: "🔄 ควรสลับเมนู", repeatBadgeClass: "badge--blue" },
    { key: "pre_workout", label: "ก่อนออกกำลังกาย (20–60 นาทีก่อนฝึก)", icon: "🍌", slotClass: "meal-slot--pre", repeatTag: "✅ กินซ้ำทุกวันได้", repeatBadgeClass: "badge--emerald" },
    { key: "post_workout", label: "หลังออกกำลังกาย (ภายใน 30–60 นาที)", icon: "💪", slotClass: "meal-slot--post", repeatTag: "✅ กินซ้ำทุกวันได้", repeatBadgeClass: "badge--emerald" },
    { key: "dinner", label: "มื้อเย็น (18:30 – 20:00)", icon: "🌙", slotClass: "meal-slot--dinner", repeatTag: "🔄 ควรสลับเมนู", repeatBadgeClass: "badge--blue" }
  ];

  const pickedBase = slots.map((s) => {
    const list = modePool[s.key] || [];
    const baseIdx = state.mealIndices[s.key] || 0;
    const isPinned = Boolean(state.pinnedMeals && state.pinnedMeals[s.key]);
    const custom = useExactToday && state.customMeals && state.customMeals[s.key];

    if (custom) {
      return { ...s, meal: custom, isCustom: true, isPinned, totalChoices: list.length, curNum: (baseIdx % Math.max(1, list.length)) + 1 };
    }
    const effectiveIdx = (useExactToday || isPinned)
      ? (baseIdx % Math.max(1, list.length))
      : ((baseIdx + dayOffset) % Math.max(1, list.length));
    return { ...s, meal: list[effectiveIdx], isCustom: false, isPinned, totalChoices: list.length, curNum: effectiveIdx + 1 };
  });

  const nonCustomSum = pickedBase.filter((i) => !i.isCustom).reduce((acc, item) => acc + item.meal.kcal, 0);
  const customSum = pickedBase.filter((i) => i.isCustom).reduce((acc, item) => acc + item.meal.kcal, 0);
  const remainingTarget = Math.max(400, plan.targetCalories - customSum);
  const scale = nonCustomSum > 0 ? clamp(remainingTarget / nonCustomSum, 0.8, 1.45) : 1;

  let portionBadge = "สัดส่วนมาตรฐาน 1 ที่";
  if (scale >= 1.15) portionBadge = `เพิ่มข้าว/โปรตีน +${Math.round((scale - 1) * 100)}% ตามเป้า`;
  else if (scale <= 0.9) portionBadge = `ลดข้าวลงเล็กน้อย ${Math.round((1 - scale) * 100)}% ตามเป้า`;

  let sumKcal = 0, sumP = 0, sumC = 0, sumF = 0;
  const resolvedList = pickedBase.map((item) => {
    const mult = item.isCustom ? 1 : scale;
    const kcal = Math.round((item.meal.kcal * mult) / 5) * 5;
    const p = Math.round(item.meal.p * mult);
    const c = Math.round(item.meal.c * mult);
    const f = Math.round(item.meal.f * mult);
    sumKcal += kcal; sumP += p; sumC += c; sumF += f;
    return {
      ...item,
      kcal, p, c, f,
      macroLine: `${kcal} kcal • โปรตีน ${p}g • คาร์บ ${c}g • ไขมัน ${f}g`
    };
  });

  const byKey = {};
  resolvedList.forEach((m) => { byKey[m.key] = m; });

  return {
    list: resolvedList,
    byKey,
    scale,
    portionBadge,
    totals: { kcal: sumKcal, p: sumP, c: sumC, f: sumF }
  };
}

function buildCustomTimelineSteps(dayObj, plan, meals, workoutDay, exPreview) {
  const { bf, ln, pre, post, dn } = meals;
  const isRest = workoutDay.isRest;
  const ct = getCustomTimeForDate(dayObj.iso);

  const wakeMin = parseTimeToMin(ct.wake, 420);
  const lunchMin = parseTimeToMin(ct.lunch, 720);
  const workEndMin = parseTimeToMin(ct.workEnd, 1080);
  const workoutMin = parseTimeToMin(ct.workout, 1140);
  const sleepMin = parseTimeToMin(ct.sleep, 1380);
  const workoutDur = state.lifestyle === "flexible" ? 50 : 35;
  const workoutEndMin = workoutMin + workoutDur;

  const isMorningWorkout = workoutMin < lunchMin - 60;
  const isLateWorkout = workoutEndMin >= 1230;
  const hasLongGapBeforeWorkout = !isMorningWorkout && (workoutMin - lunchMin >= 330);

  const steps = [];

  if (isMorningWorkout) {
    const preStart = Math.max(0, workoutMin - 30);
    steps.push({
      key: "pre_workout",
      mealSlotKey: "pre_workout",
      time: `${minToHHMM(preStart)} – ${minToHHMM(workoutMin)}`,
      startMin: preStart, endMin: workoutMin,
      phase: "🍌 ก่อนออกกำลังกาย",
      title: `ตื่นนอน ดื่มน้ำ 500 มล. + ก่อนออกกำลังกาย: ${pre.meal.name}`,
      body: `${pre.meal.desc} (${pre.macroLine})`,
      tip: pre.meal.tip,
      isOtHighlight: false
    });

    steps.push({
      key: "workout",
      time: `${minToHHMM(workoutMin)} – ${minToHHMM(workoutEndMin)}`,
      startMin: workoutMin, endMin: workoutEndMin,
      phase: isRest ? "🧘 พักฟื้นตอนเช้า" : "🏋️ ออกกำลังกายตอนเช้า",
      title: isRest ? `วันพักฟื้น: ${workoutDay.title}` : `${workoutDay.title} (${workoutDay.duration})`,
      body: isRest ? workoutDay.warmup : `ท่าหลักวันนี้: ${exPreview || "ตามตาราง"} • เผาผลาญ ${workoutDay.estBurn}`,
      tip: "ออกกำลังกายตอนเช้าก่อนทำงานช่วยกระตุ้นสมาธิและไม่เสี่ยงโดน OT ตอนเย็นมาตัดแผน!",
      isWorkoutStep: true,
      isOtHighlight: false
    });

    const postStart = workoutEndMin + 10;
    steps.push({
      key: "post_workout",
      mealSlotKey: "post_workout",
      time: `${minToHHMM(postStart)} – ${minToHHMM(postStart + 25)}`,
      startMin: postStart, endMin: postStart + 25,
      phase: "💪 หลังออกกำลังกาย",
      title: `หลังออกกำลังกาย: ${post.meal.name}`,
      body: `${post.meal.desc} (${post.macroLine})`,
      tip: post.meal.tip,
      isOtHighlight: false
    });

    const bfStart = Math.max(postStart + 35, wakeMin + 90);
    steps.push({
      key: "morning",
      mealSlotKey: "breakfast",
      time: `${minToHHMM(bfStart)} – ${minToHHMM(bfStart + 45)}`,
      startMin: bfStart, endMin: bfStart + 45,
      phase: "🌅 มื้อเช้า",
      title: `มื้อเช้า: ${bf.meal.name}`,
      body: `${bf.meal.desc} (${bf.macroLine})`,
      tip: bf.meal.tip,
      isOtHighlight: false
    });

    steps.push({
      key: "lunch",
      mealSlotKey: "lunch",
      time: `${minToHHMM(lunchMin)} – ${minToHHMM(lunchMin + 60)}`,
      startMin: lunchMin, endMin: lunchMin + 60,
      phase: "☀️ มื้อเที่ยง",
      title: `มื้อเที่ยง: ${ln.meal.name}`,
      body: `${ln.meal.desc} (${ln.macroLine})`,
      tip: ln.meal.tip,
      isOtHighlight: false
    });

    const dinnerMin = Math.min(sleepMin - 150, Math.max(workEndMin + 30, 1080));
    steps.push({
      key: "dinner",
      mealSlotKey: "dinner",
      time: `${minToHHMM(dinnerMin)} – ${minToHHMM(dinnerMin + 45)}`,
      startMin: dinnerMin, endMin: dinnerMin + 45,
      phase: "🌙 มื้อเย็น",
      title: `มื้อเย็น: ${dn.meal.name}`,
      body: `${dn.meal.desc} (${dn.macroLine})`,
      tip: dn.meal.tip,
      isOtHighlight: false
    });
  } else {
    steps.push({
      key: "morning",
      mealSlotKey: "breakfast",
      time: `${minToHHMM(wakeMin)} – ${minToHHMM(wakeMin + 60)}`,
      startMin: wakeMin, endMin: wakeMin + 60,
      phase: "🌅 มื้อเช้า",
      title: `ตื่นนอน ดื่มน้ำ 500 มล. + มื้อเช้า: ${bf.meal.name}`,
      body: `${bf.meal.desc} (${bf.macroLine})`,
      tip: bf.meal.tip,
      isOtHighlight: false
    });

    steps.push({
      key: "lunch",
      mealSlotKey: "lunch",
      time: `${minToHHMM(lunchMin)} – ${minToHHMM(lunchMin + 60)}`,
      startMin: lunchMin, endMin: lunchMin + 60,
      phase: "☀️ มื้อเที่ยง",
      title: `มื้อเที่ยง: ${ln.meal.name}`,
      body: `${ln.meal.desc} (${ln.macroLine})`,
      tip: ln.meal.tip,
      isOtHighlight: false
    });

    if (isLateWorkout && hasLongGapBeforeWorkout) {
      // Late workout (e.g. OT): Eat Dinner BEFORE late shift/workout, then Pre-Workout -> Workout -> Light Post-Workout!
      const earlyDinnerMin = Math.max(lunchMin + 270, Math.min(workEndMin - 120, 1020));
      steps.push({
        key: "dinner",
        mealSlotKey: "dinner",
        time: `${minToHHMM(earlyDinnerMin)} – ${minToHHMM(earlyDinnerMin + 35)}`,
        startMin: earlyDinnerMin, endMin: earlyDinnerMin + 35,
        phase: "🌙 มื้อเย็น (กินก่อนเลิกดึก)",
        title: `มื้อเย็นก่อนทำโอที/เลิกดึก: ${dn.meal.name}`,
        body: `${dn.meal.desc} (${dn.macroLine}) — กินก่อนเลิกงาน ${ct.workEnd} น. เพื่อกันหิวและไม่หนักท้องก่อนนอน`,
        tip: dn.meal.tip,
        isOtHighlight: true
      });

      const preMin = Math.max(earlyDinnerMin + 90, workoutMin - 45);
      steps.push({
        key: "pre_workout",
        mealSlotKey: "pre_workout",
        time: `${minToHHMM(preMin)} – ${minToHHMM(preMin + 25)}`,
        startMin: preMin, endMin: preMin + 25,
        phase: "🍌 ก่อนออกกำลังกาย",
        title: `ก่อนออกกำลังกาย (${ct.workout} น.): ${pre.meal.name}`,
        body: `${pre.meal.desc} (${pre.macroLine})`,
        tip: pre.meal.tip,
        isOtHighlight: true
      });

      steps.push({
        key: "workout",
        time: `${minToHHMM(workoutMin)} – ${minToHHMM(workoutEndMin)}`,
        startMin: workoutMin, endMin: workoutEndMin,
        phase: isRest ? "🧘 พักฟื้นรอบดึก" : "🏋️ ออกกำลังกายรอบดึก",
        title: isRest ? `วันพักฟื้น: ${workoutDay.title}` : `${workoutDay.title} (${workoutDay.duration})`,
        body: isRest ? workoutDay.warmup : `ท่าหลักวันนี้: ${exPreview || "ตามตาราง"} • เผาผลาญ ${workoutDay.estBurn}`,
        tip: "เล่นให้จบก่อนเข้านอนอย่างน้อย 1.5 ชม. และคูลดาวน์ยืดเหยียด 5 นาทีเพื่อให้หลับลึก",
        isWorkoutStep: true,
        isOtHighlight: true
      });

      const postStart = workoutEndMin + 10;
      steps.push({
        key: "post_workout",
        mealSlotKey: "post_workout",
        time: `${minToHHMM(postStart)} – ${minToHHMM(postStart + 25)}`,
        startMin: postStart, endMin: postStart + 25,
        phase: "💪 หลังออกกำลังกาย (ย่อยง่าย)",
        title: `หลังออกกำลังกายก่อนนอน: ${post.meal.name}`,
        body: `${post.meal.desc} (${post.macroLine}) — โปรตีนดูดซึมไวไม่หนักท้องก่อนนอน ${ct.sleep} น.`,
        tip: post.meal.tip,
        isOtHighlight: true
      });
    } else {
      const preMin = Math.max(lunchMin + 120, workoutMin - 50);
      steps.push({
        key: "pre_workout",
        mealSlotKey: "pre_workout",
        time: `${minToHHMM(preMin)} – ${minToHHMM(preMin + 30)}`,
        startMin: preMin, endMin: preMin + 30,
        phase: "🍌 ก่อนออกกำลังกาย",
        title: `ก่อนออกกำลังกาย (${ct.workout} น.): ${pre.meal.name}`,
        body: `${pre.meal.desc} (${pre.macroLine})`,
        tip: pre.meal.tip,
        isOtHighlight: false
      });

      steps.push({
        key: "workout",
        time: `${minToHHMM(workoutMin)} – ${minToHHMM(workoutEndMin)}`,
        startMin: workoutMin, endMin: workoutEndMin,
        phase: isRest ? "🧘 พักฟื้น" : "🏋️ ออกกำลังกาย",
        title: isRest ? `วันพักฟื้น: ${workoutDay.title}` : `${workoutDay.title} (${workoutDay.duration})`,
        body: isRest ? workoutDay.warmup : `ท่าหลักวันนี้: ${exPreview || "ตามตาราง"} • เผาผลาญ ${workoutDay.estBurn}`,
        tip: `จัดรอบฝึกหลังเลิกงาน ${ct.workEnd} น. ได้พอดี จิบน้ำระหว่างเซ็ตให้ครบ`,
        isWorkoutStep: true,
        isOtHighlight: false
      });

      const postStart = workoutEndMin + 10;
      steps.push({
        key: "post_workout",
        mealSlotKey: "post_workout",
        time: `${minToHHMM(postStart)} – ${minToHHMM(postStart + 25)}`,
        startMin: postStart, endMin: postStart + 25,
        phase: "💪 หลังออกกำลังกาย",
        title: `หลังออกกำลังกายทันที: ${post.meal.name}`,
        body: `${post.meal.desc} (${post.macroLine})`,
        tip: post.meal.tip,
        isOtHighlight: false
      });

      const dinnerStart = Math.min(sleepMin - 90, postStart + 40);
      steps.push({
        key: "dinner",
        mealSlotKey: "dinner",
        time: `${minToHHMM(dinnerStart)} – ${minToHHMM(dinnerStart + 45)}`,
        startMin: dinnerStart, endMin: dinnerStart + 45,
        phase: "🌙 มื้อเย็น",
        title: `มื้อเย็น: ${dn.meal.name}`,
        body: `${dn.meal.desc} (${dn.macroLine})`,
        tip: dn.meal.tip,
        isOtHighlight: false
      });
    }
  }

  steps.push({
    key: "sleep",
    time: `${minToHHMM(sleepMin)} – ${minToHHMM(wakeMin)}`,
    startMin: sleepMin, endMin: 1440,
    phase: "😴 พักผ่อน",
    title: `เข้านอนตามเวลาที่ตั้งไว้ (${ct.sleep} น.)`,
    body: "วางมือถือห่างเตียง 20 นาทีก่อนนอน การนอนครบ 7–8 ชม. ช่วยลดฮอร์โมนความหิวและซ่อมแซมกล้ามเนื้อได้เต็มที่",
    tip: `ตั้งเป้าตื่นพรุ่งนี้เวลา ${ct.wake} น. และดื่มน้ำ 1 แก้วทันทีหลังตื่น`,
    isOtHighlight: false
  });

  return steps.sort((a, b) => a.startMin - b.startMin);
}

function buildDailyTimelineSteps(dayObj, shift, plan, todayIso) {
  const dayIdx = dayObj.dayIdx;
  const isToday = dayObj.iso === todayIso;
  const todayDowIdx = new Date().getDay() === 0 ? 6 : new Date().getDay() - 1;
  const dayOffset = ((dayIdx - todayDowIdx) % 7 + 7) % 7;

  const resolved = getResolvedDaily5Meals(plan, dayOffset, isToday);
  const bf = resolved.byKey.breakfast;
  const ln = resolved.byKey.lunch;
  const pre = resolved.byKey.pre_workout;
  const post = resolved.byKey.post_workout;
  const dn = resolved.byKey.dinner;

  const weekWorkouts = generateWeeklyWorkouts();
  const workoutDay = weekWorkouts[dayIdx];
  const isRest = workoutDay.isRest;
  const exPreview = workoutDay.exercises.map((e) => e.nameTh.split(" (")[0]).join(" • ");

  let steps;
  if (shift === "custom") {
    steps = buildCustomTimelineSteps(dayObj, plan, { bf, ln, pre, post, dn }, workoutDay, exPreview);
  } else if (shift === "ot") {
    // OT SHIFT (20:00): All 5 synced meals — Dinner at 17:00 before OT -> Pre-Workout 19:40 -> Workout 20:30 -> Light Post-Workout 21:05!
    steps = [
      {
        key: "morning",
        mealSlotKey: "breakfast",
        time: "07:00 – 08:30",
        startMin: 360, endMin: 570,
        phase: "🌅 มื้อเช้า",
        title: `ตื่นนอน ดื่มน้ำ 500 มล. + มื้อเช้า: ${bf.meal.name}`,
        body: `${bf.meal.desc} (${bf.macroLine})`,
        tip: bf.meal.tip,
        isOtHighlight: false
      },
      {
        key: "lunch",
        mealSlotKey: "lunch",
        time: "12:00 – 13:00",
        startMin: 690, endMin: 840,
        phase: "☀️ มื้อเที่ยง",
        title: `มื้อเที่ยง: ${ln.meal.name}`,
        body: `${ln.meal.desc} (${ln.macroLine})`,
        tip: "ห้ามอดข้าวเที่ยงวันมี OT! และงดกาแฟ/ชาหลัง 14:00 น. จะได้หลับง่ายหลังเลิกดึก",
        isOtHighlight: false
      },
      {
        key: "dinner",
        mealSlotKey: "dinner",
        time: "17:00 – 17:30",
        startMin: 990, endMin: 1080,
        phase: "🌙 มื้อเย็น (กินก่อนทำ OT)",
        title: `มื้อเย็นก่อนทำโอที: ${dn.meal.name}`,
        body: `${dn.meal.desc} (${dn.macroLine}) — ย้ายมื้อเย็นมากินตอน 17:00 ก่อนเริ่ม OT เพื่อไม่ให้หิวจัดและไม่กินหนักตอนดึก!`,
        tip: "ทริคเด็ดวันมี OT เลิก 2 ทุ่ม: กินมื้อเย็นหลักก่อนทำ OT แล้วค่อยกินโปรตีนเบาๆ หลังออกกำลังกายตอน 3 ทุ่ม แคลอรี่ทั้งวันจะตรงเป๊ะ 100%",
        isOtHighlight: true
      },
      {
        key: "pre_workout",
        mealSlotKey: "pre_workout",
        time: "19:45 – 20:15",
        startMin: 1170, endMin: 1230,
        phase: "🍌 ก่อนออกกำลังกาย",
        title: `ก่อนออกกำลังกาย (ใกล้เลิก OT): ${pre.meal.name}`,
        body: `${pre.meal.desc} (${pre.macroLine})`,
        tip: pre.meal.tip,
        isOtHighlight: true
      },
      {
        key: "workout",
        time: "20:30 – 21:00",
        startMin: 1230, endMin: 1265,
        phase: isRest ? "🧘 พักฟื้นหลัง OT" : "🏋️ ออกกำลังกายรอบดึก",
        title: isRest
          ? `วันพักฟื้นหลังโอที: ยืดเหยียดคลายคอ-บ่า-ไหล่ 10–15 นาที`
          : `ออกกำลังกายฉบับกระชับหลังเลิก OT: ${workoutDay.title}`,
        body: isRest
          ? workoutDay.warmup
          : `ท่าหลักวันนี้: ${exPreview || "ตามตาราง"} (เน้นคุณภาพ 20–25 นาที ไม่เล่น HIIT หนักเกินก่อนนอน)`,
        tip: "ถ้าวันไหนเหนื่อย OT มาก สามารถกดโหมด '⚙️ กำหนดเวลาเอง' ย้ายรอบฝึกไปตอนเช้าแทนได้ครับ",
        isWorkoutStep: true,
        isOtHighlight: true
      },
      {
        key: "post_workout",
        mealSlotKey: "post_workout",
        time: "21:05 – 21:30",
        startMin: 1265, endMin: 1350,
        phase: "💪 หลังออกกำลังกาย",
        title: `หลังออกกำลังกาย (ย่อยง่ายก่อนนอน): ${post.meal.name}`,
        body: `${post.meal.desc} (${post.macroLine}) + น้ำเปล่า 400 มล.`,
        tip: post.meal.tip,
        isOtHighlight: true
      },
      {
        key: "sleep",
        time: "23:00 – 06:30",
        startMin: 1350, endMin: 1440,
        phase: "😴 พักผ่อน",
        title: "อาบน้ำอุ่นคลายกล้ามเนื้อ & นอนหลับ 7–7.5 ชั่วโมง",
        body: "วางมือถือห่างเตียง 20 นาทีก่อนนอน การนอนดีช่วยลดฮอร์โมนหิวและเร่งการเผาผลาญไขมัน",
        tip: "ดื่มน้ำจิบเล็กน้อยก่อนนอน ไม่ดื่มทีละเยอะจะได้ไม่ตื่นเข้าห้องน้ำกลางดึก",
        isOtHighlight: false
      }
    ];
  } else if (shift === "dayoff") {
    // DAY OFF: All 5 synced meals
    steps = [
      {
        key: "morning",
        mealSlotKey: "breakfast",
        time: "08:00 – 08:45",
        startMin: 420, endMin: 540,
        phase: "🌅 มื้อเช้า",
        title: `ดื่มน้ำ 500 มล. + มื้อเช้า: ${bf.meal.name}`,
        body: `${bf.meal.desc} (${bf.macroLine})`,
        tip: bf.meal.tip,
        isOtHighlight: false
      },
      {
        key: "pre_workout",
        mealSlotKey: "pre_workout",
        time: "09:30 – 09:50",
        startMin: 540, endMin: 600,
        phase: "🍌 ก่อนออกกำลังกาย",
        title: `ก่อนออกกำลังกาย: ${pre.meal.name}`,
        body: `${pre.meal.desc} (${pre.macroLine})`,
        tip: pre.meal.tip,
        isOtHighlight: false
      },
      {
        key: "workout",
        time: "10:00 – 10:45",
        startMin: 600, endMin: 650,
        phase: isRest ? "🧘 พักฟื้นวันหยุด" : "🏋️ ออกกำลังกายช่วงสาย",
        title: isRest ? `วันพักฟื้น: ${workoutDay.title}` : `จัดเต็มวันหยุด: ${workoutDay.title} (${workoutDay.duration})`,
        body: isRest ? workoutDay.warmup : `ท่าหลักวันนี้: ${exPreview || "ตามตาราง"} • เผาผลาญ ${workoutDay.estBurn}`,
        tip: isRest ? "ชั่งน้ำหนักตอนเช้าวันหยุดและบันทึกในแท็บ 'ผลลัพธ์' เพื่อติดตามกราฟจริง" : "ดื่มน้ำจิบระหว่างเซ็ตให้ครบ 500–700 มล.",
        isWorkoutStep: true,
        isOtHighlight: false
      },
      {
        key: "post_workout",
        mealSlotKey: "post_workout",
        time: "10:55 – 11:25",
        startMin: 650, endMin: 720,
        phase: "💪 หลังออกกำลังกาย",
        title: `หลังออกกำลังกายทันที: ${post.meal.name}`,
        body: `${post.meal.desc} (${post.macroLine}) + น้ำเปล่า 500 มล.`,
        tip: post.meal.tip,
        isOtHighlight: false
      },
      {
        key: "lunch",
        mealSlotKey: "lunch",
        time: "13:00 – 14:00",
        startMin: 750, endMin: 900,
        phase: "☀️ มื้อเที่ยง",
        title: `มื้อเที่ยง: ${ln.meal.name}`,
        body: `${ln.meal.desc} (${ln.macroLine})`,
        tip: ln.meal.tip,
        isOtHighlight: false
      },
      {
        key: "dinner",
        mealSlotKey: "dinner",
        time: "18:30 – 19:30",
        startMin: 1080, endMin: 1200,
        phase: "🌙 มื้อเย็น",
        title: `มื้อเย็น: ${dn.meal.name}`,
        body: `${dn.meal.desc} (${dn.macroLine})`,
        tip: dn.meal.tip,
        isOtHighlight: false
      },
      {
        key: "sleep",
        time: "22:30 – 06:30",
        startMin: 1320, endMin: 1440,
        phase: "😴 พักผ่อน",
        title: "ยืดเหยียด 5 นาที & นอนเต็มอิ่ม 8 ชั่วโมง",
        body: "กล้ามเนื้อเติบโตและฟื้นฟู 100% ช่วงหลับลึก",
        tip: "เข้านอนเวลาใกล้เคียงวันทำงานเพื่อไม่ให้นาฬิกาชีวิตรวนในเช้าวันจันทร์",
        isOtHighlight: false
      }
    ];
  } else {
    // NORMAL WORKDAY (17:00): All 5 synced meals separated clearly!
    steps = [
      {
        key: "morning",
        mealSlotKey: "breakfast",
        time: "07:00 – 08:30",
        startMin: 360, endMin: 570,
        phase: "🌅 มื้อเช้า",
        title: `ตื่นนอน ดื่มน้ำ 500 มล. + มื้อเช้า: ${bf.meal.name}`,
        body: `${bf.meal.desc} (${bf.macroLine})`,
        tip: bf.meal.tip,
        isOtHighlight: false
      },
      {
        key: "lunch",
        mealSlotKey: "lunch",
        time: "12:00 – 13:00",
        startMin: 690, endMin: 840,
        phase: "☀️ มื้อเที่ยง",
        title: `มื้อเที่ยง: ${ln.meal.name}`,
        body: `${ln.meal.desc} (${ln.macroLine})`,
        tip: ln.meal.tip,
        isOtHighlight: false
      },
      {
        key: "pre_workout",
        mealSlotKey: "pre_workout",
        time: "16:00 – 16:30",
        startMin: 930, endMin: 1050,
        phase: "🍌 ก่อนออกกำลังกาย",
        title: `ก่อนออกกำลังกาย (ก่อนเลิก 17:00): ${pre.meal.name}`,
        body: `${pre.meal.desc} (${pre.macroLine})`,
        tip: pre.meal.tip,
        isOtHighlight: false
      },
      {
        key: "workout",
        time: "17:45 – 18:30",
        startMin: 1050, endMin: 1110,
        phase: isRest ? "🚶 พักฟื้นหลังเลิกงาน" : "🏋️ ออกกำลังกายหลังเลิกงาน 17:00",
        title: isRest ? `วันพักฟื้น: ${workoutDay.title}` : `${workoutDay.title} (${workoutDay.duration})`,
        body: isRest ? workoutDay.warmup : `ท่าหลักวันนี้: ${exPreview || "ตามตาราง"} • เผาผลาญ ${workoutDay.estBurn}`,
        tip: "เลิกงาน 17:00 เป็นช่วงเวลาทองของการออกกำลังกาย ช่วยคลายเครียดจากงานและทำให้นอนหลับลึกขึ้นมาก",
        isWorkoutStep: true,
        isOtHighlight: false
      },
      {
        key: "post_workout",
        mealSlotKey: "post_workout",
        time: "18:35 – 18:55",
        startMin: 1110, endMin: 1140,
        phase: "💪 หลังออกกำลังกาย",
        title: `หลังออกกำลังกายทันที: ${post.meal.name}`,
        body: `${post.meal.desc} (${post.macroLine}) + น้ำเปล่า 500 มล.`,
        tip: post.meal.tip,
        isOtHighlight: false
      },
      {
        key: "dinner",
        mealSlotKey: "dinner",
        time: "19:15 – 20:00",
        startMin: 1140, endMin: 1230,
        phase: "🌙 มื้อเย็น",
        title: `มื้อเย็น: ${dn.meal.name}`,
        body: `${dn.meal.desc} (${dn.macroLine})`,
        tip: dn.meal.tip,
        isOtHighlight: false
      },
      {
        key: "sleep",
        time: "22:30 – 06:30",
        startMin: 1320, endMin: 1440,
        phase: "😴 พักผ่อน",
        title: "งดอาหารดึก & นอนหลับให้ครบ 7–8 ชั่วโมง",
        body: "หากหิวดึกจริงๆ ดื่มน้ำอุ่น ชาคาโมมายล์ หรือกินไข่ขาวต้ม 1–2 ฟองได้",
        tip: "เตรียมชุดออกกำลังกายและขวดน้ำไว้สำหรับวันพรุ่งนี้ จะช่วยให้ทำต่อเนื่องได้ 100%",
        isOtHighlight: false
      }
    ];
  }

  return { steps, totals: resolved.totals, isToday };
}

function renderDailyScheduleTab(plan) {
  updateLiveClockBanner();
  const weekOffset = Number(state.dailyWeekOffset) || 0;
  const weekDates = getRealWeekDates(weekOffset);
  const todayIso = toLocalIsoDate(new Date());

  // Default selectedCalendarDate to today if unset or outside current displayed week
  if (!state.selectedCalendarDate || !weekDates.some((d) => d.iso === state.selectedCalendarDate)) {
    const todayInWeek = weekDates.find((d) => d.iso === todayIso);
    state.selectedCalendarDate = todayInWeek ? todayInWeek.iso : weekDates[0].iso;
  }

  const activeDayObj = weekDates.find((d) => d.iso === state.selectedCalendarDate) || weekDates[0];
  const activeShift = getShiftForDate(activeDayObj.iso, activeDayObj.dayIdx);
  const doneDatesSet = new Set((state.workoutHistory || []).map((h) => h.date));

  // 1. Render 7-Day Real Calendar Strip
  const stripEl = document.getElementById("dailyCalendarStrip");
  if (stripEl) {
    stripEl.innerHTML = weekDates.map((d) => {
      const isToday = d.iso === todayIso;
      const isSelected = d.iso === activeDayObj.iso;
      const sh = getShiftForDate(d.iso, d.dayIdx);
      const isWorkoutLogged = doneDatesSet.has(d.iso);
      const ct = getCustomTimeForDate(d.iso);
      const shiftLabel = sh === "ot"
        ? "🌙 OT 20:00"
        : (sh === "dayoff"
            ? "🌴 หยุด"
            : (sh === "custom" ? `⚙️ ฝึก ${ct.workout}` : "🕔 17:00"));
      const shiftTagClass = sh === "ot"
        ? "cal-mini-tag--ot"
        : (sh === "custom" ? "cal-mini-tag--custom" : "");

      return `
        <button type="button" class="cal-day-card ${isToday ? "cal-day-card--today" : ""} ${isSelected ? "active" : ""}" data-cal-iso="${d.iso}">
          <span class="cal-day-dow">${d.dowShort}</span>
          <span class="cal-day-date">${d.dateNum}</span>
          <span class="cal-day-month">${d.monthShort} ${String(d.yearTh).slice(-2)}</span>
          <div class="cal-day-pills">
            ${isToday ? `<span class="cal-mini-tag cal-mini-tag--today">วันนี้</span>` : ""}
            <span class="cal-mini-tag ${shiftTagClass}">${shiftLabel}</span>
            ${isWorkoutLogged ? `<span class="cal-mini-tag cal-mini-tag--done">✓ ฝึกแล้ว</span>` : ""}
          </div>
        </button>
      `;
    }).join("");

    stripEl.querySelectorAll("[data-cal-iso]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedCalendarDate = btn.dataset.calIso;
        const nowPlan = calculatePlan();
        renderDailyScheduleTab(nowPlan);
        renderTimelineTab(nowPlan);
        saveState();
      });
    });
  }

  // 2. Render Shift Selector Card for Selected Date
  const shiftCard = document.getElementById("dailyShiftCard");
  if (shiftCard) {
    const isToday = activeDayObj.iso === todayIso;
    const ct = getCustomTimeForDate(activeDayObj.iso);
    const shiftSummary = activeShift === "ot"
      ? "<strong>🌙 โหมดมีโอที เลิกงาน 20:00 น.:</strong> เพิ่มมื้อคั่นเวลา <strong>17:00 น.</strong> กันหิวและเติมแรงก่อน OT → เล่นแบบกระชับ 20–25 นาทีตอน 20:30 น. → ปิดด้วยโปรตีนย่อยง่ายไม่หนักท้องก่อนนอน"
      : activeShift === "dayoff"
        ? "<strong>🌴 โหมดวันหยุด / WFH:</strong> จัดเวลาออกกำลังกายช่วงสาย <strong>10:00 น.</strong> (หรือย้ายไปบ่ายตามสะดวก) พร้อมเติมโปรตีนหลังฝึกและคุมอาหารครบ 3 มื้อหลัก"
        : activeShift === "custom"
          ? `<strong>⚙️ โหมดกำหนดเวลาเอง:</strong> ตื่น <strong>${ct.wake} น.</strong> • เที่ยง <strong>${ct.lunch} น.</strong> • เลิกงาน <strong>${ct.workEnd} น.</strong> • ออกกำลังกาย <strong>${ct.workout} น.</strong> • นอน <strong>${ct.sleep} น.</strong> — ระบบคำนวณเวลามื้อก่อนฝึก / มื้อคั่น / หลังฝึกให้อัตโนมัติ!`
          : "<strong>🕔 โหมดเลิกงานปกติ 17:00 น.:</strong> กินรองท้องก่อนฝึกตอน <strong>16:00 น.</strong> → เลิกงานปุ๊บออกกำลังกายตอน 17:45 น. → ปิดท้ายด้วยมื้อเย็นโปรตีนสูงฟื้นฟูกล้ามเนื้อตอน 18:45 น.";

    const noteClass = activeShift === "ot"
      ? "shift-note-box--ot"
      : (activeShift === "dayoff"
          ? "shift-note-box--dayoff"
          : (activeShift === "custom" ? "shift-note-box--custom" : "shift-note-box--normal"));

    const customPanelHtml = activeShift === "custom"
      ? `
        <div class="custom-time-panel">
          <div class="custom-time-grid">
            <div class="input-box">
              <label for="ctWake">🌅 ตื่นนอน / เช้า</label>
              <input type="time" id="ctWake" value="${ct.wake}" />
            </div>
            <div class="input-box">
              <label for="ctLunch">☀️ พักเที่ยง</label>
              <input type="time" id="ctLunch" value="${ct.lunch}" />
            </div>
            <div class="input-box">
              <label for="ctWorkEnd">💼 เลิกงาน</label>
              <input type="time" id="ctWorkEnd" value="${ct.workEnd}" />
            </div>
            <div class="input-box">
              <label for="ctWorkout">🏋️ ออกกำลังกาย</label>
              <input type="time" id="ctWorkout" value="${ct.workout}" />
            </div>
            <div class="input-box">
              <label for="ctSleep">😴 เข้านอน</label>
              <input type="time" id="ctSleep" value="${ct.sleep}" />
            </div>
          </div>
          <div class="custom-time-actions">
            <span class="muted small">💡 ปรับเวลาด้านบนแล้วตารางมื้อก่อน/หลังฝึกจะคำนวณให้ทันทีอัตโนมัติ</span>
            <button type="button" class="btn btn-outline btn-sm" id="applyCustomWeekdaysBtn">📋 ใช้เวลานี้กับวันทำงานทั้งสัปดาห์ (จ.–ศ.)</button>
          </div>
        </div>
      `
      : "";

    shiftCard.innerHTML = `
      <div class="shift-banner-top">
        <div>
          <span class="step-badge">📅 วัน${activeDayObj.dowFull}ที่ ${activeDayObj.dateNum} ${activeDayObj.monthFull} ${activeDayObj.yearTh} ${isToday ? "• วันนี้" : ""}</span>
          <h3>วันนี้เลิกงานกี่โมง? เลือกหรือกำหนดเวลาเองได้</h3>
        </div>
        <div class="segmented segmented--sm" id="dayShiftSwitch">
          <button type="button" class="seg-btn ${activeShift === "normal" ? "active" : ""}" data-shift="normal">🕔 เลิก 17:00</button>
          <button type="button" class="seg-btn ${activeShift === "ot" ? "active" : ""}" data-shift="ot">🌙 OT 20:00</button>
          <button type="button" class="seg-btn ${activeShift === "dayoff" ? "active" : ""}" data-shift="dayoff">🌴 วันหยุด</button>
          <button type="button" class="seg-btn ${activeShift === "custom" ? "active" : ""}" data-shift="custom">⚙️ กำหนดเวลาเอง</button>
        </div>
      </div>
      <div class="shift-note-box ${noteClass}">${shiftSummary}</div>
      ${customPanelHtml}
    `;

    shiftCard.querySelectorAll("[data-shift]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.dayShifts = state.dayShifts || {};
        state.dayShifts[activeDayObj.iso] = btn.dataset.shift;
        if (btn.dataset.shift === "custom" && (!state.customTimes || !state.customTimes[activeDayObj.iso])) {
          state.customTimes = state.customTimes || {};
          state.customTimes[activeDayObj.iso] = { ...DEFAULT_CUSTOM_TIME };
        }
        const nowPlan = calculatePlan();
        renderDailyScheduleTab(nowPlan);
        renderTimelineTab(nowPlan);
        saveState();
        const lblMap = {
          ot: "โหมดมี OT เลิก 20:00 น.",
          dayoff: "โหมดวันหยุด",
          custom: "โหมดกำหนดเวลาเอง",
          normal: "โหมดเลิกงาน 17:00 น."
        };
        showToast(`ปรับวัน${activeDayObj.dowFull}ที่ ${activeDayObj.dateNum} ${activeDayObj.monthShort} เป็น${lblMap[btn.dataset.shift]}แล้ว`);
      });
    });

    if (activeShift === "custom") {
      const bindTime = (id, field) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener("change", () => {
          state.customTimes = state.customTimes || {};
          state.customTimes[activeDayObj.iso] = {
            ...getCustomTimeForDate(activeDayObj.iso),
            [field]: el.value || DEFAULT_CUSTOM_TIME[field]
          };
          saveState();
          // Update timeline, calendar badge & summary text without destroying focused time input
          const updatedCt = getCustomTimeForDate(activeDayObj.iso);
          const noteEl = shiftCard.querySelector(".shift-note-box");
          if (noteEl) {
            noteEl.innerHTML = `<strong>⚙️ โหมดกำหนดเวลาเอง:</strong> ตื่น <strong>${updatedCt.wake} น.</strong> • เที่ยง <strong>${updatedCt.lunch} น.</strong> • เลิกงาน <strong>${updatedCt.workEnd} น.</strong> • ออกกำลังกาย <strong>${updatedCt.workout} น.</strong> • นอน <strong>${updatedCt.sleep} น.</strong> — ระบบคำนวณเวลามื้อก่อนฝึก / มื้อคั่น / หลังฝึกให้อัตโนมัติ!`;
          }
          const activeCalTag = document.querySelector(`.cal-day-card[data-cal-iso="${activeDayObj.iso}"] .cal-mini-tag--custom`);
          if (activeCalTag) {
            activeCalTag.textContent = `⚙️ ฝึก ${updatedCt.workout}`;
          }
          renderDailyTimelineOnly(activeDayObj, "custom", calculatePlan(), todayIso);
          showToast("อัปเดตตารางตามเวลาใหม่แล้ว!");
        });
      };
      bindTime("ctWake", "wake");
      bindTime("ctLunch", "lunch");
      bindTime("ctWorkEnd", "workEnd");
      bindTime("ctWorkout", "workout");
      bindTime("ctSleep", "sleep");

      const applyAllBtn = document.getElementById("applyCustomWeekdaysBtn");
      if (applyAllBtn) {
        applyAllBtn.addEventListener("click", () => {
          const currentCustom = getCustomTimeForDate(activeDayObj.iso);
          state.dayShifts = state.dayShifts || {};
          state.customTimes = state.customTimes || {};
          weekDates.slice(0, 5).forEach((d) => {
            state.dayShifts[d.iso] = "custom";
            state.customTimes[d.iso] = { ...currentCustom };
          });
          renderDailyScheduleTab(calculatePlan());
          saveState();
          showToast("คัดลอกเวลาที่กำหนดเองไปใช้วันจันทร์–ศุกร์ทั้งสัปดาห์แล้ว!");
        });
      }
    }
  }

  // 3. Render Hourly Timeline with Live NOW highlight & checkboxes
  renderDailyTimelineOnly(activeDayObj, activeShift, plan, todayIso);
}

function renderDailyTimelineOnly(activeDayObj, activeShift, plan, todayIso) {
  const timelineWrap = document.getElementById("dailyTimelineWrap");
  if (timelineWrap) {
    const built = buildDailyTimelineSteps(activeDayObj, activeShift, plan, todayIso);
    const steps = built.steps;
    const totals = built.totals;
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const isToday = activeDayObj.iso === todayIso;

    const summaryBarHtml = `
      <div class="canteen-budget-bar" style="margin-bottom:4px;">
        <div>
          🥗 <strong>ซิงก์ครบ 5 มื้อจากหน้าคุมอาหาร:</strong>
          <strong class="num text-emerald">${formatNum(totals.kcal)} kcal</strong>
          <span class="muted">(โปรตีน ${totals.p}g • คาร์บ ${totals.c}g • ไขมัน ${totals.f}g)</span>
        </div>
        <button type="button" class="link-btn" id="jumpToNutritionFromDaily">🔄 เปลี่ยน/สลับเมนูในหน้าคุมอาหาร →</button>
      </div>
    `;

    timelineWrap.innerHTML = summaryBarHtml + steps.map((st) => {
      const checkKey = `${activeDayObj.iso}_${st.key}`;
      const isDone = Boolean(state.dailyChecks && state.dailyChecks[checkKey]);
      const isNow = isToday && nowMin >= st.startMin && nowMin < st.endMin;

      return `
        <article class="routine-slot ${isNow ? "routine-slot--now" : ""} ${isDone ? "routine-slot--done" : ""}">
          <button type="button" class="ex-check" data-daily-check="${checkKey}" data-is-workout="${st.isWorkoutStep ? "1" : "0"}" title="ติ๊กถูกเมื่อทำช่วงเวลานี้แล้ว">✓</button>
          <div class="routine-time-col">
            <span class="routine-time">${st.time}</span>
            <span class="routine-phase">${st.phase}</span>
            ${isNow ? `<span class="badge badge--emerald">🔴 ตอนนี้</span>` : ""}
          </div>
          <div class="routine-content-col">
            <div class="routine-title-row">
              <span class="routine-title">${escapeHtml(st.title)}</span>
              ${st.isOtHighlight ? `<span class="badge badge--amber">แผนวันมี OT</span>` : ""}
            </div>
            <p class="routine-body">${escapeHtml(st.body)}</p>
            <div class="routine-tip ${st.isOtHighlight ? "routine-tip--ot" : ""}">💡 ${escapeHtml(st.tip)}</div>
            ${st.isWorkoutStep ? `
              <div class="routine-actions">
                <button type="button" class="btn btn-outline btn-sm" data-open-workout-day="${activeDayObj.dayIdx}">🏋️ เปิดดูท่าเล่น & น้ำหนักของวันนี้ →</button>
              </div>
            ` : ""}
            ${st.mealSlotKey && isToday ? `
              <div class="routine-actions">
                <button type="button" class="btn btn-outline btn-sm" data-quick-swap-daily="${st.mealSlotKey}">🔄 สลับเมนูมื้อนี้</button>
              </div>
            ` : ""}
          </div>
        </article>
      `;
    }).join("");

    const jumpNutri = document.getElementById("jumpToNutritionFromDaily");
    if (jumpNutri) {
      jumpNutri.addEventListener("click", () => switchTab("nutrition"));
    }

    timelineWrap.querySelectorAll("[data-quick-swap-daily]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const slot = btn.dataset.quickSwapDaily;
        if (state.customMeals && state.customMeals[slot]) {
          delete state.customMeals[slot];
        } else {
          state.mealIndices[slot] = (state.mealIndices[slot] || 0) + 1;
        }
        const nowPlan = calculatePlan();
        renderNutritionTab(nowPlan);
        renderDailyTimelineOnly(activeDayObj, activeShift, nowPlan, todayIso);
        saveState();
        showToast("สลับเมนูมื้อนี้แล้ว (ซิงก์ตรงกับหน้าคุมอาหารทันที!)");
      });
    });

    timelineWrap.querySelectorAll("[data-daily-check]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.dailyCheck;
        state.dailyChecks = state.dailyChecks || {};
        const nextVal = !state.dailyChecks[key];
        state.dailyChecks[key] = nextVal;

        // Two-way sync between daily workout checkbox and Workout History for that real date
        if (btn.dataset.isWorkout === "1") {
          if (nextVal) {
            state.selectedDayIdx = activeDayObj.dayIdx;
            recordWorkoutLog(activeDayObj.iso, activeShift === "ot" ? "ทำหลังเลิก OT 20:00 น." : "ทำตามแผนรายวันครบ");
          } else {
            state.workoutHistory = (state.workoutHistory || []).filter((h) => h.date !== activeDayObj.iso);
            renderWorkoutHistory(calculatePlan());
            showToast(`ยกเลิกสถานะ "ฝึกแล้ว" วันที่ ${formatThaiDate(activeDayObj.iso)} เรียบร้อย`);
          }
        }
        const nowPlan = calculatePlan();
        renderDailyScheduleTab(nowPlan);
        renderTimelineTab(nowPlan);
        saveState();
      });
    });

    timelineWrap.querySelectorAll("[data-open-workout-day]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedDayIdx = Number(btn.dataset.openWorkoutDay);
        renderWorkoutTab(calculatePlan());
        switchTab("workout");
      });
    });
  }
}

/* ================= WORKOUT TAB RENDER ================= */
let selectedAnatomyGroupId = null;

function renderMuscleAnatomyMap(days, plan) {
  const card = document.getElementById("muscleAnatomyCard");
  if (!card || typeof MUSCLE_ANATOMY_MAP === "undefined") return;

  const isHome = state.location === "home";
  const weekExIds = new Set();
  days.forEach((d) => (d.exercises || []).forEach((e) => weekExIds.add(e.id)));

  let totalZones = 0;
  let coveredZones = 0;

  const groupStates = MUSCLE_ANATOMY_MAP.map((grp) => {
    const zoneStates = grp.zones.map((z) => {
      totalZones++;
      const allIds = [...(z.homeIds || []), ...(z.gymIds || [])];
      const hit = allIds.some((id) => weekExIds.has(id));
      if (hit) coveredZones++;
      const locIds = isHome ? z.homeIds : z.gymIds;
      return { ...z, hit, exIds: locIds && locIds.length ? locIds : allIds };
    });
    return { ...grp, zoneStates };
  });

  const activeGroup = groupStates.find((g) => g.id === selectedAnatomyGroupId) || null;
  const pct = Math.round((coveredZones / Math.max(1, totalZones)) * 100);

  let drawerHtml = "";
  if (activeGroup) {
    drawerHtml = `
      <div class="anatomy-explorer-drawer">
        <div class="card-header-inline" style="margin-bottom:6px;">
          <div>
            <strong>${activeGroup.icon} เจาะลึกท่าเล่น ${activeGroup.name} (${isHome ? "ที่บ้าน" : "ที่ยิม"})</strong>
            <p class="muted small">แบ่งครบทั้ง ${activeGroup.countLabel} — คลิกดูภาพเคลื่อนไหว วิธีเล่น หรือคลิป YouTube ได้ทันที</p>
          </div>
          <button type="button" class="link-btn" id="closeAnatomyDrawerBtn">ปิดดูย่อ ✕</button>
        </div>
        <div class="anatomy-drawer-list">
          ${activeGroup.zoneStates.map((z) => {
            const exObj = EXERCISES[z.exIds[0]];
            if (!exObj) return "";
            const load = getRecommendedLoad(exObj, plan);
            const vid = getExerciseVideoLinks(exObj);
            return `
              <div class="anatomy-ex-mini">
                <div>
                  <span class="badge ${z.hit ? "badge--emerald" : "badge--blue"}" style="margin-bottom:4px;">${z.hit ? "✅ มีในตารางสัปดาห์นี้" : "เสริมเพิ่มได้"} • ${z.label}</span>
                  <div style="font-weight:700;font-size:0.88rem;">${escapeHtml(exObj.nameTh)}</div>
                  <div class="muted" style="font-size:0.76rem;">⚖️ ${load.short} • ${exObj.equipment}</div>
                </div>
                <div style="display:flex;flex-direction:column;gap:5px;flex-shrink:0;">
                  <button type="button" class="btn btn-outline btn-sm" data-anatomy-modal="${exObj.id}">🖼️ ดูท่า</button>
                  <a href="${vid.thUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-video-outline btn-sm">▶️ คลิป</a>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `;
  }

  card.innerHTML = `
    <div class="card-header-inline" style="margin-bottom:4px;">
      <div>
        <span class="step-badge">🗺️ FULL-BODY ANATOMY AUDIT</span>
        <h3>แผนที่กล้ามเนื้อทั่วร่างกายครบ 6 กลุ่มหลัก (${totalZones} ส่วนย่อย)</h3>
        <p class="muted small">คลิกที่แต่ละส่วน (เช่น หน้าอก บน-กลาง-ล่าง / หลัง 4 ส่วน / ขา-น่อง) เพื่อดูท่าเล่นเฉพาะจุดได้ทันที</p>
      </div>
      <span class="badge badge--emerald num">✅ ตารางสัปดาห์นี้ครอบคลุม ${coveredZones} / ${totalZones} จุด (${pct}%)</span>
    </div>
    <div class="anatomy-grid">
      ${groupStates.map((g) => `
        <button type="button" class="anatomy-group-card ${selectedAnatomyGroupId === g.id ? "active" : ""}" data-anatomy-group="${g.id}">
          <div class="anatomy-group-head">
            <span class="anatomy-group-title">${g.icon} ${g.name}</span>
            <span class="muted" style="font-size:0.72rem;font-weight:600;">${g.countLabel}</span>
          </div>
          <div class="anatomy-zones-wrap">
            ${g.zoneStates.map((z) => `<span class="zone-pill ${z.hit ? "" : "zone-pill--miss"}">${z.hit ? "✓ " : ""}${z.label}</span>`).join("")}
          </div>
        </button>
      `).join("")}
    </div>
    ${drawerHtml}
  `;

  card.querySelectorAll("[data-anatomy-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.anatomyGroup;
      selectedAnatomyGroupId = selectedAnatomyGroupId === id ? null : id;
      renderMuscleAnatomyMap(days, plan);
    });
  });

  const closeBtn = document.getElementById("closeAnatomyDrawerBtn");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      selectedAnatomyGroupId = null;
      renderMuscleAnatomyMap(days, plan);
    });
  }

  card.querySelectorAll("[data-anatomy-modal]").forEach((btn) => {
    btn.addEventListener("click", () => openExerciseModal(btn.dataset.anatomyModal));
  });
}

function renderWorkoutTab(plan) {
  const days = generateWeeklyWorkouts();
  renderMuscleAnatomyMap(days, plan);
  if (state.selectedDayIdx < 0 || state.selectedDayIdx >= days.length) {
    state.selectedDayIdx = 0;
  }
  const activeDay = days[state.selectedDayIdx];

  // Day Strip
  const strip = document.getElementById("workoutDayStrip");
  strip.innerHTML = days.map((d, idx) => `
    <button type="button" class="day-pill ${idx === state.selectedDayIdx ? "active" : ""} ${d.isRest ? "day-pill--rest" : ""}" data-day="${idx}">
      <span class="day-pill-name">${d.day}</span>
      <span class="day-pill-focus">${d.shortFocus}</span>
      <span class="day-pill-tag">${d.isRest ? "พักฟื้น" : d.duration}</span>
    </button>
  `).join("");

  strip.querySelectorAll(".day-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedDayIdx = Number(btn.dataset.day);
      renderWorkoutTab(calculatePlan());
      saveState();
    });
  });

  // Hero card for selected day
  const lvlBadge = state.level === "beginner"
    ? `<span class="badge badge--blue">🌱 ฉบับมือใหม่ (เน้นฟอร์มปลอดภัย)</span>`
    : `<span class="badge badge--violet">🏆 ฉบับมืออาชีพ (ความเข้มข้นสูง)</span>`;
  const locBadge = state.location === "home"
    ? `<span class="badge badge--emerald">🏠 ที่บ้าน</span>`
    : `<span class="badge badge--dark">🏋️ ที่ยิม</span>`;

  document.getElementById("dayHeroCard").innerHTML = `
    <div class="day-hero-top">
      <div>
        <span class="step-badge">วัน${activeDay.day}</span>
        <h3>${activeDay.title}</h3>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${locBadge}
        ${lvlBadge}
      </div>
    </div>
    <div class="day-hero-meta">
      <span class="meta-chip">⏱️ เวลาฝึก: <strong>${activeDay.duration}</strong></span>
      <span class="meta-chip">🔥 เผาผลาญโดยประมาณ: <strong>${activeDay.estBurn}</strong></span>
      <span class="meta-chip">📋 จำนวนท่า: <strong>${activeDay.exercises.length} ท่า</strong></span>
    </div>
    <div class="warmup-box">
      <strong>🔥 วอร์มอัพ / คำแนะนำวันนี้:</strong> ${activeDay.warmup}
    </div>
  `;

  // Exercise List
  const listEl = document.getElementById("exerciseList");
  const effectiveEq = getEffectiveHomeEquipment();
  if (!activeDay.exercises.length) {
    listEl.innerHTML = `
      <div class="card" style="text-align:center; padding: 36px 24px;">
        <div style="font-size:2.4rem; margin-bottom:8px;">🧘‍♂️</div>
        <h3 style="margin-bottom:6px;">วันนี้เป็นวันพักฟื้นกล้ามเนื้อ (Rest Day)</h3>
        <p class="muted" style="max-width:480px; margin:0 auto;">
          กล้ามเนื้อซ่อมแซมและเติบโตในช่วงที่คุณพักผ่อนและนอนหลับ แนะนำให้เดินเบาๆ 6,000–8,000 ก้าว ยืดเหยียด 10 นาที และยังคงกินโปรตีนให้ถึงเป้า <strong>${plan.proteinG} กรัม</strong>
        </p>
      </div>
    `;
  } else {
    listEl.innerHTML = activeDay.exercises.map((ex, i) => {
      const cfg = state.level === "beginner" ? ex.beginner : ex.pro;
      const checkKey = `${state.selectedDayIdx}_${ex.id}`;
      const isDone = Boolean(state.checkedExercises[checkKey]);
      const noteClass = state.level === "beginner" ? "ex-beginner-note" : "ex-pro-note";
      const restLabel = cfg.restSec > 0 ? `พัก ${cfg.restSec} วิ` : "ทำต่อเนื่อง";
      const matchedGear = state.location === "home" && ex.eqTag && effectiveEq.has(ex.eqTag);
      const loadInfo = getRecommendedLoad(ex, plan);
      const videoLinks = getExerciseVideoLinks(ex);
      const demoSvg = getExerciseDemoSvg(ex);

      return `
        <article class="exercise-card ${isDone ? "done" : ""}">
          <button type="button" class="ex-check" data-check="${checkKey}" title="ติ๊กถูกเมื่อเล่นครบ">✓</button>
          <button type="button" class="ex-demo-thumb" data-modal-ex="${ex.id}" title="คลิกดูภาพขยายและคลิปสอนท่านี้">
            ${demoSvg}
          </button>
          <div>
            <div class="ex-title-row">
              <span class="badge badge--emerald">ท่าที่ ${i + 1}</span>
              ${matchedGear ? `<span class="badge badge--violet">✨ ใช้อุปกรณ์ของคุณ</span>` : ""}
              <span class="ex-name">${ex.nameTh}</span>
              <span class="ex-en">${ex.nameEn}</span>
            </div>
            <div class="ex-specs">
              <span class="spec-pill spec-pill--sets">${cfg.sets} เซ็ต × ${cfg.reps}</span>
              <span class="spec-pill spec-pill--weight">⚖️ ${loadInfo.short}</span>
              <span class="spec-pill">⏱️ ${restLabel}</span>
              <span class="spec-pill">🎯 ${ex.muscle}</span>
              <span class="spec-pill">🧰 ${ex.equipment}</span>
            </div>
            <p class="ex-cue"><strong>โฟกัส:</strong> ${ex.steps[0]} • <strong>การหายใจ:</strong> ${ex.breathing}</p>
            <div class="${noteClass}">${cfg.note}</div>
          </div>
          <div class="ex-actions">
            <button type="button" class="btn btn-outline btn-sm" data-modal-ex="${ex.id}">🖼️ ท่าเล่น & วิธีทำ</button>
            <a href="${videoLinks.thUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-video-outline btn-sm">▶️ คลิปสอน</a>
            ${cfg.restSec > 0 ? `<button type="button" class="btn btn-sm" style="background:var(--surface-soft);border:1px solid var(--border);" data-start-rest="${cfg.restSec}">⏱️ พัก ${cfg.restSec} วิ</button>` : ""}
          </div>
        </article>
      `;
    }).join("");

    // Bind checkboxes
    listEl.querySelectorAll("[data-check]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.check;
        state.checkedExercises[key] = !state.checkedExercises[key];
        renderWorkoutTab(calculatePlan());
        saveState();
      });
    });

    // Bind detail modal
    listEl.querySelectorAll("[data-modal-ex]").forEach((btn) => {
      btn.addEventListener("click", () => openExerciseModal(btn.dataset.modalEx));
    });

    // Bind quick rest timer trigger
    listEl.querySelectorAll("[data-start-rest]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = Number(btn.dataset.startRest);
        setTimerSeconds(sec);
        startTimer();
        showToast(`เริ่มจับเวลาพัก ${sec} วินาที`);
      });
    });
  }

  // Progress bar update
  const totalEx = activeDay.exercises.length;
  const doneEx = activeDay.exercises.filter((ex) => state.checkedExercises[`${state.selectedDayIdx}_${ex.id}`]).length;
  const pct = totalEx > 0 ? Math.round((doneEx / totalEx) * 100) : 100;
  document.getElementById("todayProgressFill").style.width = `${pct}%`;
  document.getElementById("todayProgressText").textContent = totalEx > 0 ? `${doneEx} / ${totalEx} ท่า` : "วันพักฟื้น";
  document.getElementById("todayProgressHint").textContent =
    totalEx > 0 && doneEx === totalEx
      ? "🎉 เยี่ยมมาก! คุณฝึกครบทุกท่าของวันนี้แล้ว กดปุ่มบันทึกประวัติและกินอาหารหลังฝึกได้เลย"
      : "ติ๊กถูกที่แต่ละท่าเมื่อเล่นครบเซ็ต แล้วกดบันทึกว่าวันนี้ทำเสร็จแล้ว";

  renderWorkoutHistory(plan);

  // Coaching guide card (Beginner vs Pro)
  const guideCard = document.getElementById("levelGuideCard");
  if (state.level === "beginner") {
    guideCard.innerHTML = `
      <h3>🌱 คู่มือสำหรับมือใหม่</h3>
      <p class="muted small">หลัก 4 ข้อที่ทำให้เห็นผลไวและไม่เจ็บตัว</p>
      <ul class="guide-list">
        <li><strong>โฟกัสฟอร์มก่อนน้ำหนัก:</strong> ยกช้าๆ คุมจังหวะได้ ไม่เหวี่ยงตัว</li>
        <li><strong>เลือกน้ำหนักพอดี:</strong> 2 ครั้งสุดท้ายของเซ็ตต้องรู้สึกตึงและท้าทายแต่ยังคุมท่าได้</li>
        <li><strong>ปวดตึง (DOMS) ช่วง 2 สัปดาห์แรกเป็นเรื่องปกติ:</strong> ดื่มน้ำเยอะๆ และเดินเบาๆ จะหายไวขึ้น</li>
        <li><strong>สม่ำเสมอชนะความหนัก:</strong> ฝึก 25 นาที 4 วันทุกสัปดาห์ ดีกว่าหักโหมวันเดียวแล้วเลิก</li>
      </ul>
      <button type="button" class="btn btn-outline btn-sm btn-full" style="margin-top:12px;" id="jumpPrePostFoodBtn">🍌 ดูอาหารก่อน & หลังออกกำลังกาย →</button>
    `;
  } else {
    guideCard.innerHTML = `
      <h3>🏆 คู่มือฉบับมืออาชีพ (Pro)</h3>
      <p class="muted small">เทคนิคทะลุจุดตันและกระตุ้น Hypertrophy สูงสุด</p>
      <ul class="guide-list">
        <li><strong>Progressive Overload:</strong> จดน้ำหนัก/จำนวนครั้ง พยายามเพิ่ม +2.5% หรือ +1 ครั้งทุก 1–2 สัปดาห์</li>
        <li><strong>คุมความเข้มข้น RPE 8–9 (RIR 1–2):</strong> เหลือแรงสำรองไว้เพียง 1–2 ครั้งก่อนหมดแรงในเซ็ตหลัก</li>
        <li><strong>Tempo 3-1-1:</strong> ผ่อนน้ำหนักลงช้า 3 วิ (Eccentric) ค้างจุดยืด 1 วิ ดันขึ้นกระชับ 1 วิ</li>
        <li><strong>Deload ทุก 6–8 สัปดาห์:</strong> ลดปริมาณเซ็ตลง 40% เป็นเวลา 1 สัปดาห์เพื่อฟื้นฟูระบบประสาท</li>
      </ul>
      <button type="button" class="btn btn-outline btn-sm btn-full" style="margin-top:12px;" id="jumpPrePostFoodBtn">🍌 ดูอาหารก่อน & หลังออกกำลังกาย →</button>
    `;
  }

  const jumpPrePost = document.getElementById("jumpPrePostFoodBtn");
  if (jumpPrePost) {
    jumpPrePost.addEventListener("click", () => {
      switchTab("nutrition");
      setTimeout(() => {
        const el = document.getElementById("prePostWorkoutCard");
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 80);
    });
  }
}

function getTodayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatThaiDate(isoStr) {
  if (!isoStr) return "";
  const parts = isoStr.split("-");
  if (parts.length !== 3) return isoStr;
  const months = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  const yearTh = Number(parts[0]) + 543;
  const monthIdx = clamp(Number(parts[1]) - 1, 0, 11);
  const day = Number(parts[2]);
  return `${day} ${months[monthIdx]} ${yearTh}`;
}

function recordWorkoutLog(dateStr, noteStr) {
  const days = generateWeeklyWorkouts();
  const activeDay = days[state.selectedDayIdx] || days[0];
  const totalCount = activeDay.exercises.length;
  const doneCount = activeDay.exercises.filter((ex) => state.checkedExercises[`${state.selectedDayIdx}_${ex.id}`]).length;

  const entry = {
    id: String(Date.now()),
    date: dateStr || getTodayIsoDate(),
    dayLabel: `วัน${activeDay.day}`,
    title: activeDay.title,
    completedCount: doneCount > 0 ? doneCount : totalCount,
    totalCount,
    location: state.location === "home" ? "ที่บ้าน" : "ที่ยิม",
    level: state.level === "beginner" ? "มือใหม่" : "มืออาชีพ",
    note: (noteStr || "").trim()
  };

  state.workoutHistory = state.workoutHistory || [];
  // Replace existing entry for same date + title so there are no accidental duplicates
  const existingIdx = state.workoutHistory.findIndex((h) => h.date === entry.date && h.title === entry.title);
  if (existingIdx >= 0) {
    state.workoutHistory[existingIdx] = entry;
  } else {
    state.workoutHistory.unshift(entry);
  }

  saveState();
  renderWorkoutHistory(calculatePlan());
  showToast(`🎉 บันทึกสำเร็จ! วันที่ ${formatThaiDate(entry.date)} ออกกำลังกายเรียบร้อยแล้ว`);
}

function renderWorkoutHistory(plan) {
  const history = [...(state.workoutHistory || [])].sort((a, b) => b.date.localeCompare(a.date));
  const todayStr = getTodayIsoDate();
  const isTodayDone = history.some((h) => h.date === todayStr);

  // Count sessions in the last 7 days
  const weekCutoff = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  const uniqueDatesThisWeek = new Set(history.filter((h) => h.date >= weekCutoff).map((h) => h.date)).size;

  const statsEl = document.getElementById("historyStatsBadges");
  if (statsEl) {
    statsEl.innerHTML = `
      <span class="badge badge--emerald num">✅ ทำไปแล้วทั้งหมด ${history.length} ครั้ง</span>
      <span class="badge badge--blue num">📆 7 วันล่าสุด ${uniqueDatesThisWeek} / ${plan.daysPerWeek} วัน</span>
    `;
  }

  const quickBtn = document.getElementById("quickLogTodayBtn");
  if (quickBtn) {
    quickBtn.textContent = isTodayDone ? "✅ บันทึกแล้ววันนี้ (กดอัปเดตซ้ำได้)" : "🏁 บันทึกว่าวันนี้ทำเสร็จแล้ว!";
  }

  const dateInput = document.getElementById("workoutLogDate");
  if (dateInput && !dateInput.value) {
    dateInput.value = todayStr;
  }

  const listEl = document.getElementById("workoutHistoryList");
  if (!listEl) return;

  if (!history.length) {
    listEl.innerHTML = `<p class="muted small" style="padding:6px 0;">ยังไม่มีประวัติการฝึก — หลังออกกำลังกายเสร็จ กดปุ่ม <strong>"🏁 บันทึกว่าวันนี้ทำแล้ว"</strong> เพื่อเก็บสถิติรายวันได้เลยครับ</p>`;
    return;
  }

  listEl.innerHTML = history.slice(0, 20).map((h) => {
    const isToday = h.date === todayStr;
    const countBadge = h.totalCount > 0 ? `<span class="badge badge--emerald num">ครบ ${h.completedCount}/${h.totalCount} ท่า</span>` : `<span class="badge badge--blue">วันพักฟื้น/เดิน</span>`;
    return `
      <div class="history-item ${isToday ? "history-item--today" : ""}">
        <div class="history-item-main">
          <div class="history-item-top">
            <span class="badge badge--dark num">📅 ${formatThaiDate(h.date)}</span>
            ${isToday ? `<span class="badge badge--emerald">วันนี้</span>` : ""}
            <strong>${escapeHtml(h.title)}</strong>
            ${countBadge}
          </div>
          <span class="muted" style="font-size:0.78rem;">
            ${escapeHtml(h.dayLabel)} • ${escapeHtml(h.location)} • ${escapeHtml(h.level)}${h.note ? ` — "${escapeHtml(h.note)}"` : ""}
          </span>
        </div>
        <button type="button" class="checkin-delete" data-del-workout="${h.id}" title="ลบประวัติ">ลบ</button>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll("[data-del-workout]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.delWorkout;
      const target = (state.workoutHistory || []).find((item) => item.id === id);
      state.workoutHistory = (state.workoutHistory || []).filter((item) => item.id !== id);
      if (target && state.dailyChecks) {
        const stillHasDate = state.workoutHistory.some((h) => h.date === target.date);
        if (!stillHasDate) {
          delete state.dailyChecks[`${target.date}_workout`];
        }
      }
      saveState();
      const planNow = calculatePlan();
      renderWorkoutHistory(planNow);
      renderDailyScheduleTab(planNow);
      showToast("ลบรายการประวัติออกกำลังกายแล้ว");
    });
  });
}

function openExerciseModal(exId) {
  const ex = EXERCISES[exId];
  if (!ex) return;
  const plan = calculatePlan();
  const loadInfo = getRecommendedLoad(ex, plan);
  const videoLinks = getExerciseVideoLinks(ex);
  const demoSvg = getExerciseDemoSvg(ex);
  const cfg = state.level === "beginner" ? ex.beginner : ex.pro;
  const altCfg = state.level === "beginner" ? ex.pro : ex.beginner;
  const altLabel = state.level === "beginner" ? "🏆 หากอัปเกรดเป็นฉบับมืออาชีพ" : "🌱 ตัวเลือกฉบับมือใหม่";

  document.getElementById("modalBody").innerHTML = `
    <span class="step-badge">${ex.location === "home" ? "🏠 ที่บ้าน" : "🏋️ ที่ยิม"} • ${ex.equipment}</span>
    <h2 id="modalTitle" style="margin-bottom:4px;">${ex.nameTh}</h2>
    <p class="muted" style="margin-bottom:10px;">${ex.nameEn} — กล้ามเนื้อเป้าหมาย: ${ex.muscle}</p>

    <div class="ex-demo-stage" id="modalDemoStage">
      <div class="ex-demo-stage-svg">${demoSvg}</div>
      <div class="ex-demo-info">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:0.92rem;">🎬 ตัวอย่างท่าเคลื่อนไหว & คลิปสอน</strong>
          <button type="button" class="btn btn-outline btn-sm" id="toggleDemoAnimBtn">⏸️ หยุดภาพ</button>
        </div>
        <p class="muted small">สีเขียวคือกลุ่มกล้ามเนื้อหลักที่ออกแรง • แตะปุ่มด้านล่างเพื่อเปิดดูคลิปสอนท่าที่ถูกต้องบน YouTube ได้ทันที</p>
        <div class="ex-video-links">
          <a href="${videoLinks.thUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-video btn-sm">▶️ คลิปสอนภาษาไทย (YouTube)</a>
          <a href="${videoLinks.enUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-video-outline btn-sm">🎬 คลิปเทคนิคสากล (EN)</a>
        </div>
      </div>
    </div>

    <div class="ex-specs">
      <span class="spec-pill spec-pill--sets">${cfg.sets} เซ็ต × ${cfg.reps}</span>
      <span class="spec-pill spec-pill--weight">⚖️ ${loadInfo.short}</span>
      <span class="spec-pill">⏱️ พัก ${cfg.restSec} วินาที</span>
      <span class="spec-pill">🌬️ ${ex.breathing}</span>
    </div>

    <div class="modal-box" style="background:var(--amber-soft);border:1px solid rgba(234,88,12,0.28);color:#9a3412;margin-top:10px;">
      <strong>⚖️ น้ำหนักที่แนะนำเฉพาะคุณ (${state.gender === "male" ? "ชาย" : "หญิง"} ${plan.weight} กก. • ${state.level === "beginner" ? "มือใหม่" : "มืออาชีพ"}):</strong><br/>
      ${loadInfo.detail}<br/>
      <span style="font-size:0.8rem;opacity:0.9;">• <strong>วิธีเช็คว่าหนักพอดีไหม:</strong> 2 ครั้งสุดท้ายของเซ็ตต้องรู้สึกตึงและออกแรงจริงแต่ยังคุมฟอร์มสวย — ถ้ายกครบแล้วเหลือแรงเกิน 4 ครั้งให้เพิ่มน้ำหนัก +1–2.5 กก. ในรอบถัดไป</span>
    </div>

    <h4 style="margin-top:14px;">ขั้นตอนการเล่นทีละสเต็ป</h4>
    <ol class="modal-steps">
      ${ex.steps.map((s) => `<li>${s}</li>`).join("")}
    </ol>

    <div class="modal-box modal-box--tip">
      <strong>💡 เคล็ดลับสำหรับระดับของคุณ:</strong><br/>${cfg.note}
    </div>
    <div class="modal-box modal-box--warn">
      <strong>⚠️ ข้อควรระวัง / จุดที่มักทำผิด:</strong><br/>${ex.mistakes}
    </div>
    <div class="modal-box" style="background:var(--surface-soft);border:1px solid var(--border);margin-top:10px;">
      <strong>${altLabel}:</strong> ${altCfg.sets} เซ็ต × ${altCfg.reps} — ${altCfg.note}
    </div>
  `;

  const toggleBtn = document.getElementById("toggleDemoAnimBtn");
  const stage = document.getElementById("modalDemoStage");
  if (toggleBtn && stage) {
    toggleBtn.addEventListener("click", () => {
      const paused = stage.classList.toggle("paused");
      toggleBtn.textContent = paused ? "▶️ เล่นภาพต่อ" : "⏸️ หยุดภาพ";
    });
  }

  const modal = document.getElementById("exerciseModal");
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
}

function closeExerciseModal() {
  const modal = document.getElementById("exerciseModal");
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
}

/* ================= NUTRITION TAB RENDER ================= */
function renderNutritionTab(plan) {
  document.getElementById("nutriCalTarget").textContent = formatNum(plan.targetCalories);
  document.getElementById("macroStrategyText").textContent = plan.goalMeta.strategy;

  // Macro bars
  const pCal = plan.proteinG * 4;
  const cCal = plan.carbsG * 4;
  const fCal = plan.fatG * 9;
  const totalMacroCal = pCal + cCal + fCal;
  const pPct = Math.round((pCal / totalMacroCal) * 100);
  const cPct = Math.round((cCal / totalMacroCal) * 100);
  const fPct = Math.max(1, 100 - pPct - cPct);

  document.getElementById("macroBars").innerHTML = `
    <div>
      <div class="macro-row-head">
        <strong>🥩 โปรตีน (Protein)</strong>
        <span class="num"><strong>${plan.proteinG}g</strong> (${pPct}%)</span>
      </div>
      <div class="macro-track"><div class="macro-fill macro-fill--protein" style="width:${pPct}%"></div></div>
    </div>
    <div>
      <div class="macro-row-head">
        <strong>🍚 คาร์โบไฮเดรต (Carbs)</strong>
        <span class="num"><strong>${plan.carbsG}g</strong> (${cPct}%)</span>
      </div>
      <div class="macro-track"><div class="macro-fill macro-fill--carbs" style="width:${cPct}%"></div></div>
    </div>
    <div>
      <div class="macro-row-head">
        <strong>🥑 ไขมันดี (Healthy Fat)</strong>
        <span class="num"><strong>${plan.fatG}g</strong> (${fPct}%)</span>
      </div>
      <div class="macro-track"><div class="macro-fill macro-fill--fat" style="width:${fPct}%"></div></div>
    </div>
  `;

  // Water tracker
  document.getElementById("waterTargetLiters").textContent = `${plan.waterLiters} ลิตร`;
  const totalGlasses = clamp(plan.waterGlasses, 8, 15);
  if (state.waterCount > totalGlasses) state.waterCount = totalGlasses;

  const waterWrap = document.getElementById("waterGlasses");
  waterWrap.innerHTML = Array.from({ length: totalGlasses }, (_, i) => {
    const filled = i < state.waterCount;
    return `
      <button type="button" class="water-glass-btn ${filled ? "filled" : ""}" data-glass="${i + 1}" title="แก้วที่ ${i + 1}">
        <span>${filled ? "💧" : "🥛"}</span>
        <small>${(i + 1) * 250}ml</small>
      </button>
    `;
  }).join("");

  waterWrap.querySelectorAll(".water-glass-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.glass);
      state.waterCount = state.waterCount === idx ? idx - 1 : idx;
      renderNutritionTab(calculatePlan());
      saveState();
    });
  });

  const drunkLiters = ((state.waterCount * 250) / 1000).toFixed(2);
  document.getElementById("waterStatusText").textContent =
    `ดื่มแล้ว ${state.waterCount} / ${totalGlasses} แก้ว (${drunkLiters} ลิตร)`;

  // Select 5 daily meals using shared single-source-of-truth resolver
  const resolved = getResolvedDaily5Meals(plan, 0, true);
  const { list: resolvedList, portionBadge, totals } = resolved;

  const mealsGrid = document.getElementById("mealsGrid");
  mealsGrid.innerHTML = resolvedList.map((item) => {
    return `
      <div class="meal-card ${item.isCustom ? "meal-card--custom" : ""} ${item.isPinned ? "meal-card--pinned" : ""}">
        <div class="meal-card-top">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="meal-slot ${item.slotClass}">${item.icon} ${item.label}</span>
            <span class="badge ${item.repeatBadgeClass}">${item.repeatTag}</span>
            ${item.isCustom ? `<span class="badge badge--emerald">🍱 จากโรงอาหาร</span>` : ""}
          </div>
          <div class="meal-card-controls">
            <button type="button" class="btn btn-pin btn-sm ${item.isPinned ? "active" : ""}" data-pin-meal="${item.key}" title="ล็อกเมนูนี้ไว้กินซ้ำทุกวัน (จะไม่เปลี่ยนตอนกดสุ่มชุดใหม่)">
              ${item.isPinned ? "📌 ล็อกไว้แล้ว" : "📌 ล็อกกินซ้ำ"}
            </button>
            <button type="button" class="btn btn-outline btn-sm" data-swap="${item.key}">
              ${item.isCustom ? "↩️ กลับเมนูแนะนำ" : `🔄 สลับเมนู (${item.curNum}/${item.totalChoices})`}
            </button>
          </div>
        </div>
        <div class="meal-name">${escapeHtml(item.meal.name)}</div>
        <p class="meal-desc">${escapeHtml(item.meal.desc)}</p>
        <div class="meal-macros">
          <div class="meal-macro-item"><strong>${item.kcal}</strong><span>kcal</span></div>
          <div class="meal-macro-item"><strong class="text-emerald">${item.p}g</strong><span>โปรตีน</span></div>
          <div class="meal-macro-item"><strong class="text-blue">${item.c}g</strong><span>คาร์บ</span></div>
          <div class="meal-macro-item"><strong class="text-amber">${item.f}g</strong><span>ไขมัน</span></div>
        </div>
        <div class="meal-tip">💡 ${escapeHtml(item.meal.tip)}</div>
      </div>
    `;
  }).join("");

  mealsGrid.querySelectorAll("[data-pin-meal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slot = btn.dataset.pinMeal;
      state.pinnedMeals = state.pinnedMeals || {};
      state.pinnedMeals[slot] = !state.pinnedMeals[slot];
      const nowPlan = calculatePlan();
      renderNutritionTab(nowPlan);
      renderDailyScheduleTab(nowPlan);
      saveState();
      showToast(
        state.pinnedMeals[slot]
          ? "📌 ล็อกเมนูนี้ไว้กินซ้ำทุกวันแล้ว (กดสุ่มใหม่จะไม่เปลี่ยนมื้อนี้)"
          : "ปลดล็อกเมนูแล้ว สามารถสุ่มเปลี่ยนได้ตามปกติ"
      );
    });
  });

  mealsGrid.querySelectorAll("[data-swap]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slot = btn.dataset.swap;
      if (state.customMeals && state.customMeals[slot]) {
        delete state.customMeals[slot];
        showToast("กลับไปใช้เมนูแนะนำประจำวันแล้ว");
      } else {
        state.mealIndices[slot] = (state.mealIndices[slot] || 0) + 1;
        showToast("สลับเมนูใหม่เรียบร้อยแล้ว");
      }
      const nowPlan = calculatePlan();
      renderNutritionTab(nowPlan);
      renderDailyScheduleTab(nowPlan);
      saveState();
    });
  });

  // Sync and render canteen advisor
  const canteenInputEl = document.getElementById("canteenInput");
  if (canteenInputEl && document.activeElement !== canteenInputEl) {
    canteenInputEl.value = state.canteenInput || "";
  }
  const canteenSlotEl = document.getElementById("canteenMealSlot");
  if (canteenSlotEl) {
    const validSlots = ["breakfast", "lunch", "pre_workout", "post_workout", "dinner"];
    if (!validSlots.includes(state.canteenSlot)) state.canteenSlot = "lunch";
    canteenSlotEl.value = state.canteenSlot;
  }
  renderCanteenResults(plan);

  document.getElementById("mealTotalCompare").innerHTML = `
    <div>
      <strong>รวมเมนู 5 มื้อวันนี้:</strong>
      <span class="num">${formatNum(totals.kcal)} kcal</span>
      <span class="muted">(P ${totals.p}g • C ${totals.c}g • F ${totals.f}g)</span>
    </div>
    <span class="badge badge--emerald">${portionBadge}</span>
  `;

  // Pre-Workout & Post-Workout Nutrition Guide
  renderPrePostWorkoutNutrition(plan);

  // Practical Eating Rules Card
  const rules = state.mealMode === "busy"
    ? [
        {
          title: "🍚 สูตรสั่งร้านตามสั่งไม่ให้อ้วน",
          body: "เน้น 'ต้ม นึ่ง ย่าง ยำ ผัดน้ำ' เปลี่ยนหมูสับติดมันเป็นอกไก่/หมูสันใน/กุ้ง และขอไข่ต้มหรือไข่ดาวน้ำแทนไข่เจียว"
        },
        {
          title: "🧋 จัดการเครื่องดื่มระหว่างทำงาน",
          body: "เปลี่ยนชานม-กาแฟเย็นหวานปกติ (350–450 kcal) เป็นอเมริกาโน่ไม่หวาน ชาเขียว 0 แคล หรือลาเต้หวาน 0% ช่วยลดน้ำหนักได้เดือนละ 1–2 กก. ทันที"
        },
        {
          title: "🍗 กฎ 1 ฝ่ามือโปรตีนทุกมื้อ",
          body: "คนทำงานมักกินแป้งเกินแต่โปรตีนไม่พอ ให้พกอกไก่นุ่ม ไข่ต้ม หรือเวย์ติดโต๊ะทำงานไว้เติมช่วงบ่าย"
        }
      ]
    : [
        {
          title: "📦 สูตร Meal Prep วันอาทิตย์",
          body: "หมักอกไก่/ปลา 1–1.5 กก. ล่วงหน้า อบหรือย่างใส่กล่องแบ่ง 4 วัน คู่ข้าวกล้องและผักลวก ช่วยคุมแคลอรี่แม่นยำ 95%"
        },
        {
          title: "⏱️ จังหวะกินรอบการออกกำลังกาย",
          body: "ก่อนฝึก 60–90 นาที กินคาร์บย่อยง่าย (กล้วย/มันหวาน/ข้าว) เพื่อให้มีแรงยกหนัก และหลังฝึกกินโปรตีน 25–40g"
        },
        {
          title: "⚖️ กฎยืดหยุ่น 80 / 20",
          body: "กินคลีนตามแผน 80% ของสัปดาห์ และเหลือ 20% (1–2 มื้อต่อสัปดาห์) ให้กินของที่ชอบกับเพื่อน/ครอบครัวได้อย่างไม่เครียด"
        }
      ];

  document.getElementById("nutritionTipsCard").innerHTML = `
    <h3>📌 คัมภีร์คุมอาหารที่ใช้ได้จริงทุกวัน (${state.mealMode === "busy" ? "ฉบับคนทำงาน" : "ฉบับสายทำกินเอง"})</h3>
    <div class="tips-grid">
      ${rules.map((r) => `
        <div class="tip-item">
          <strong>${r.title}</strong>
          <p>${r.body}</p>
        </div>
      `).join("")}
    </div>
  `;
}

function renderPrePostWorkoutNutrition(plan) {
  const card = document.getElementById("prePostWorkoutCard");
  if (!card) return;

  const isBusy = state.mealMode === "busy";
  const isBulk = state.goal === "build_muscle";
  const isFatLoss = state.goal === "lose_fat";

  const postProteinMin = clamp(Math.round(plan.proteinG * 0.22), 22, 32);
  const postProteinMax = postProteinMin + 10;

  const preOptions = isBusy
    ? [
        {
          timing: "เร่งด่วน 20–30 นาทีก่อนเล่น",
          name: "กล้วยหอม 1 ลูก + กาแฟดำอเมริกาโน่ไม่หวาน (หรือน้ำเปล่า)",
          macros: "~110 kcal • คาร์บ 27g • ไขมัน 0g",
          desc: "ย่อยไวมาก เปลี่ยนเป็นพลังงานทันที ไม่จุกท้อง คาเฟอีนช่วยเพิ่มแรงยกและโฟกัส"
        },
        {
          timing: "60 นาทีก่อนเล่น (ซื้อ 7-11)",
          name: "ขนมปังโฮลวีต 1–2 แผ่น + นมโปรตีน/ไข่ต้ม 1 ฟอง",
          macros: isBulk ? "~260 kcal • โปรตีน 18g • คาร์บ 34g" : "~190 kcal • โปรตีน 14g • คาร์บ 24g",
          desc: "ให้พลังงานต่อเนื่องตลอด 30–60 นาที เหมาะมากสำหรับคนเลิกงานแล้วไปออกกำลังกายเลย"
        },
        {
          timing: "60–90 นาทีก่อนเล่น",
          name: "ข้าวปั้นโอนิกิริทูน่า/แซลมอน 1 ชิ้น (เลี่ยงไส้มายองเนส)",
          macros: "~180 kcal • โปรตีน 7g • คาร์บ 36g",
          desc: "คาร์บย่อยง่าย พกพาสะดวก มีแรงยกเวทหนักโดยไม่หน้ามืด"
        }
      ]
    : [
        {
          timing: "เร่งด่วน 20–30 นาทีก่อนเล่น",
          name: "กล้วยหอม 1 ลูก + น้ำผึ้ง 1 ช้อนชา (หรืออินทผลัม 2 เม็ด)",
          macros: "~130 kcal • คาร์บ 32g • ไขมัน 0g",
          desc: "เติมน้ำตาลในเลือดแบบคลีนทันทีก่อนฝึก HIIT หรือเวทขาหนักๆ"
        },
        {
          timing: "60–90 นาทีก่อนเล่น",
          name: "มันหวานญี่ปุ่นอบ 100–130g + ไข่ขาวต้ม 2–3 ฟอง",
          macros: "~200 kcal • โปรตีน 14g • คาร์บ 32g",
          desc: "คาร์บเชิงซ้อนปล่อยพลังงานนิ่งยาวนาน ไม่มีอาการแรงตกกลางเซ็ต"
        },
        {
          timing: "60–90 นาทีก่อนเล่น",
          name: "ข้าวโอ๊ต 40g + เวย์โปรตีน 0.5 สกู๊ป + กล้วยครึ่งลูก",
          macros: "~260 kcal • โปรตีน 18g • คาร์บ 38g",
          desc: "เหมาะมากสำหรับคนออกกำลังกายตอนเช้าหรือสายเพิ่มกล้ามเนื้อ"
        }
      ];

  const postOptions = isBusy
    ? [
        {
          timing: "สะดวกสุด (7-11 / หน้ายิม)",
          name: isFatLoss ? "อกไก่นุ่ม 7-11 (1 ชิ้น) + ฝรั่ง/แอปเปิลครึ่งลูก" : "อกไก่นุ่ม 7-11 (1 ชิ้น) + กล้วยหอม 1 ลูก + ไข่ต้ม 1 ฟอง",
          macros: isFatLoss ? "~200 kcal • โปรตีน 25g • คาร์บ 16g" : "~330 kcal • โปรตีน 31g • คาร์บ 32g",
          desc: "โปรตีนลีนสูง ไขมันต่ำมาก ซ่อมแซมกล้ามเนื้อทันทีหลังฝึก"
        },
        {
          timing: "ย่อยไวภายใน 30 นาที",
          name: isBulk ? "เวย์โปรตีน 1 สกู๊ป + กล้วยหอม 1 ลูก + ขนมปัง 1 แผ่น" : "นมโปรตีนสูงสูตรไม่เติมน้ำตาล (28–30g โปรตีน) 1 ขวด",
          macros: isBulk ? "~320 kcal • โปรตีน 28g • คาร์บ 42g" : "~190 kcal • โปรตีน 28g • คาร์บ 10g",
          desc: "ดื่มง่ายแม้เหนื่อยจนกินข้าวไม่ลง ช่วยลดอาการปวดเมื่อยล้าวันรุ่งขึ้น"
        },
        {
          timing: "มื้อหลักหลังฝึกเย็น",
          name: "ข้าวกะเพราอกไก่/สุกี้น้ำไก่ + ไข่ต้ม 1–2 ฟอง (หรือส้มตำไก่ย่างลอกหนัง)",
          macros: isBulk ? "~560 kcal • โปรตีน 42g • คาร์บ 62g" : "~430 kcal • โปรตีน 38g • คาร์บ 40g",
          desc: "รวมเป็นมื้อเย็นได้เลย ไม่ต้องกินซ้ำซ้อน อิ่มยาวไม่หิวดึก"
        }
      ]
    : [
        {
          timing: "ย่อยไวภายใน 30 นาที",
          name: isFatLoss ? "เวย์โปรตีน 1 สกู๊ป + น้ำเย็น + เบอร์รี/กล้วยครึ่งลูก" : "สมูทตี้เวย์โปรตีน 1 สกู๊ป + กล้วย 1 ลูก + ข้าวโอ๊ต 30g",
          macros: isFatLoss ? "~180 kcal • โปรตีน 25g • คาร์บ 15g" : "~350 kcal • โปรตีน 30g • คาร์บ 46g",
          desc: "ดูดซึมกรดอะมิโนเข้าสู่กล้ามเนื้อได้เร็วที่สุดหลังเวทหนัก"
        },
        {
          timing: "มื้อฟื้นฟูกล้ามเนื้อเต็มรูปแบบ",
          name: "อกไก่ย่าง/ปลากะพงย่าง 160g + ข้าวไรซ์เบอร์รี่ + ผักลวก",
          macros: isBulk ? "~540 kcal • โปรตีน 44g • คาร์บ 60g" : "~420 kcal • โปรตีน 40g • คาร์บ 38g",
          desc: "สัดส่วนโปรตีนและคาร์บสมบูรณ์แบบ ช่วยฟื้นฟูไกลโคเจนและสร้างเส้นใยกล้ามเนื้อใหม่"
        },
        {
          timing: "มื้อเบาๆ สบายท้องตอนค่ำ",
          name: "ไข่ต้ม 2 ฟอง + ไข่ขาว 2 ฟอง + กรีกโยเกิร์ต 0% + ผลไม้",
          macros: "~280 kcal • โปรตีน 32g • คาร์บ 18g",
          desc: "เหมาะมากหากออกกำลังกายดึก (20:00+) ย่อยง่ายไม่หนักท้องก่อนนอน"
        }
      ];

  card.innerHTML = `
    <div class="card-header-inline">
      <div>
        <span class="step-badge">⚡ PRE & POST WORKOUT FUEL</span>
        <h3>แนะนำอาหารก่อนออกกำลังกาย & หลังออกกำลังกาย</h3>
        <p class="muted small">ปรับตามเป้าหมาย <strong>${plan.goalMeta.name}</strong> (${isBusy ? "โหมดคนทำงาน หาซื้อง่าย" : "โหมดทำกินเอง"}) เพื่อให้ออกแรงได้เต็มที่และฟื้นฟูกล้ามเนื้อไวที่สุด</p>
      </div>
      <span class="badge badge--emerald">โปรตีนหลังฝึกแนะนำ ${postProteinMin}–${postProteinMax}g</span>
    </div>

    <div class="prepost-grid">
      <div class="prepost-col prepost-col--pre">
        <div class="prepost-head">
          <div>
            <h4>🔥 ก่อนออกกำลังกาย (Pre-Workout)</h4>
            <p class="muted small">เน้น <strong>คาร์บย่อยง่าย + ไขมันต่ำ</strong> เพื่อให้มีแรงยกเวทและไม่จุก</p>
          </div>
          <span class="badge badge--amber">20–90 นาทีก่อนเล่น</span>
        </div>
        <div class="prepost-options">
          ${preOptions.map((o) => `
            <div class="prepost-option">
              <div class="prepost-option-top">
                <strong>${o.name}</strong>
                <span class="badge badge--amber">${o.timing}</span>
              </div>
              <div class="num" style="font-size:0.76rem;color:var(--emerald);font-weight:600;margin-bottom:3px;">${o.macros}</div>
              <p>${o.desc}</p>
            </div>
          `).join("")}
        </div>
        <div class="prepost-avoid">
          <strong>⚠️ ควรเลี่ยงก่อนเล่น:</strong> ของทอด, อาหารมันจัด/กะทิ, นมวัวปริมาณมาก หรือกินอิ่มจัดก่อนเล่นน้อยกว่า 45 นาที (จะย่อยไม่ทัน จุก และแรงตก)
        </div>
      </div>

      <div class="prepost-col prepost-col--post">
        <div class="prepost-head">
          <div>
            <h4>💪 หลังออกกำลังกาย (Post-Workout)</h4>
            <p class="muted small">เน้น <strong>โปรตีน ${postProteinMin}–${postProteinMax}g + คาร์บพอดี + น้ำ 500 มล.</strong> ซ่อมแซมกล้ามเนื้อ</p>
          </div>
          <span class="badge badge--emerald">ภายใน 30–90 นาทีหลังเล่น</span>
        </div>
        <div class="prepost-options">
          ${postOptions.map((o) => `
            <div class="prepost-option">
              <div class="prepost-option-top">
                <strong>${o.name}</strong>
                <span class="badge badge--emerald">${o.timing}</span>
              </div>
              <div class="num" style="font-size:0.76rem;color:var(--emerald);font-weight:600;margin-bottom:3px;">${o.macros}</div>
              <p>${o.desc}</p>
            </div>
          `).join("")}
        </div>
        <div class="prepost-avoid">
          <strong>⚠️ ข้อควรระวังหลังเล่น:</strong> อย่าอดอาหารหลังเวทหนักเพราะร่างกายจะสลายกล้ามเนื้อและหิวตบะแตกตอนดึก (นับแคลอรี่มื้อนี้รวมในโควต้าวันละ ${formatNum(plan.targetCalories)} kcal ได้เลย)
        </div>
      </div>
    </div>
  `;
}

/* ================= SMART CANTEEN / CAFETERIA ANALYZER ================= */
function parseCanteenMenuText(rawText) {
  if (!rawText || !rawText.trim()) return [];
  const trimmed = rawText.trim();
  const hasExplicitDelim = /[\n,;،、|•]/.test(trimmed);

  let rawParts;
  if (hasExplicitDelim) {
    rawParts = trimmed.split(/[\n,;،、|•]+/);
  } else {
    // Support space-separated Thai menus e.g. "ลาบหมู ต้มจืด ผัดกะเพราหน่อไม้ น้ำพริกปลาทู"
    rawParts = trimmed.split(/\s+/);
  }

  const items = rawParts
    .map((s) => s.replace(/^\s*[\d]+[.)\-]\s*/, "").replace(/^\s*[-*]\s*/, "").trim())
    .filter((s) => s.length >= 2);
  // Deduplicate preserving order
  return [...new Set(items)].slice(0, 14);
}

function estimateThaiDish(rawName, style) {
  const text = rawName.toLowerCase();
  const isTrayMode = style === "tray";

  // 1. Find longest keyword match in CANTEEN_DISH_KB
  let matched = null;
  let bestKeyLen = 0;
  for (const entry of CANTEEN_DISH_KB) {
    for (const k of entry.keys) {
      if (text.includes(k.toLowerCase()) && k.length > bestKeyLen) {
        matched = entry;
        bestKeyLen = k.length;
      }
    }
  }

  const includesRiceWord = /(ข้าว|ก๋วยเตี๋ยว|บะหมี่|สุกี้|ผัดไทย|ผัดซีอิ๊ว|ราดหน้า|ขนมจีน|โจ๊ก|แซนด์วิช|สลัด|โยเกิร์ต|อเมริกาโน่|กาแฟ|ชา|น้ำหวาน)/.test(text);

  let kcal = matched ? matched.kcal : (isTrayMode && !includesRiceWord ? 240 : 450);
  let p = matched ? matched.p : (isTrayMode && !includesRiceWord ? 16 : 22);
  let c = matched ? matched.c : (isTrayMode && !includesRiceWord ? 14 : 50);
  let f = matched ? matched.f : (isTrayMode && !includesRiceWord ? 13 : 16);

  // If matched entry is a tray dish (portion without rice), add rice in 'ordered' single-plate mode or if user explicitly wrote "ข้าว..."
  if (matched && matched.trayDish && (!isTrayMode || text.startsWith("ข้าว"))) {
    kcal += 200;
    p += 4;
    c += 44;
  }

  let hack = matched
    ? matched.hack
    : "เน้นเลือกเนื้อสัตว์ไม่ติดมัน สั่งผัดน้ำมันน้อย ลดข้าวลงครึ่งทัพพีหากกำลังลดไขมัน และเพิ่มผักสด/ไข่ต้ม";
  let trayHack = matched && matched.trayHack
    ? matched.trayHack
    : "ชี้ขอตักเฉพาะเนื้อและผักจากส่วนบนของถาด ไม่ราดน้ำผัด/น้ำแกงก้นถาดลงข้าว คุมข้าว 1–1.5 ทัพพี และเสริมไข่ต้ม 1 ฟองได้ถ้าโปรตีนน้อย";
  let matchedCategory = matched
    ? matched.label
    : (isTrayMode ? "กับข้าวถาดทั่วไป (ประเมินจากวัตถุดิบและวิธีปรุง)" : "เมนูทั่วไป (ประเมินจากวัตถุดิบและวิธีปรุง)");

  const notes = [];

  // 2. Ingredient & cooking-method modifiers
  const hasLeanProtein = /(อกไก่|สันใน|เนื้อปลา|ปลากะพง|ปลาทู|แซลมอน|ทูน่า|กุ้ง|ทะเล|ไข่ขาว|เต้าหู้)/.test(text);
  const hasHealthyCook = /(ต้ม|นึ่ง|ย่าง|ลวก|อบ|ยำ|ลาบ|น้ำใส|แกงจืด|ต้มจืด|ผัดน้ำ|คลีน|ไม่ทอด|ไม่หนัง|ไม่หวาน|หวานน้อย|ไร้มัน)/.test(text);
  const hasHeavyFat = /(หมูกรอบ|สามชั้น|ขาหมู|ชุบแป้ง|ทอดกรอบ|ไก่ทอด|หมูทอด|เบคอน|ชีส|ครีม|มายองเนส|กะทิ|ไข่มุก|วิปครีม)/.test(text);
  const hasFried = /(ทอด|เจียว|ผัดน้ำมัน)/.test(text);
  const hasFriedEgg = /ไข่ดาว/.test(text);
  const hasBoiledEgg = /(ไข่ต้ม|ไข่ลวก|ไข่ตุ๋น)/.test(text);
  const hasExtraMeat = /(พิเศษ|เพิ่มเนื้อ|เพิ่มไก่|เพิ่มหมู)/.test(text);

  if (hasLeanProtein) {
    p += matched ? 4 : 9;
    f = Math.max(3, f - (matched ? 2 : 4));
    notes.push("โปรตีนลีนคุณภาพดี");
  }
  if (hasHealthyCook && !hasHeavyFat) {
    if (!matched) {
      kcal -= isTrayMode ? 55 : 85;
      f = Math.max(3, f - 6);
    }
    notes.push("วิธีปรุงไขมันต่ำ");
  }
  if (hasHeavyFat) {
    if (!matched) {
      kcal += isTrayMode ? 140 : 180;
      f += 14;
    }
    notes.push("ไขมันอิ่มตัว/พลังงานสูง");
  } else if (hasFried && !matched) {
    kcal += isTrayMode ? 90 : 110;
    f += 9;
    notes.push("มีน้ำมันจากการทอด");
  }

  if (hasFriedEgg && !text.includes("ไข่ดาวน้ำ") && (!matched || !matched.keys.includes("ไข่ดาว"))) {
    kcal += 130;
    p += 6;
    f += 10;
    notes.push("+ไข่ดาวทอด (~130 kcal)");
  }
  if (hasBoiledEgg && (!matched || !matched.keys.includes("ไข่ต้ม"))) {
    kcal += 75;
    p += 6;
    f += 5;
    notes.push("+ไข่ต้ม/ลวก โปรตีนดี");
  }
  if (hasExtraMeat) {
    kcal += 90;
    p += 14;
    f += 3;
    notes.push("เพิ่มปริมาณโปรตีน");
  }

  kcal = Math.max(15, Math.round(kcal / 5) * 5);
  p = Math.max(0, Math.round(p));
  c = Math.max(0, Math.round(c));
  f = Math.max(0, Math.round(f));

  return {
    name: rawName,
    category: matchedCategory,
    kcal, p, c, f,
    hack,
    trayHack,
    isTrayPortion: isTrayMode && (!matched || matched.trayDish) && !includesRiceWord,
    notes,
    isHeavyFat: hasHeavyFat || f >= (isTrayMode ? 22 : 25)
  };
}

function scoreDishForPlan(dish, plan, slot, style) {
  const isTrayMode = style === "tray";
  const slotRatios = { breakfast: 0.22, lunch: 0.30, pre_workout: 0.10, post_workout: 0.13, dinner: 0.25 };
  const fullMealBudget = Math.round(plan.targetCalories * (slotRatios[slot] || 0.28));
  const budgetProtein = Math.round(plan.proteinG * (slotRatios[slot] || 0.28));

  // For individual tray dish (1 of 2 side dishes on rice), compare against ~1/2 of the non-rice budget
  const dishBudget = dish.isTrayPortion
    ? Math.max(150, Math.round((fullMealBudget - 180) / 2))
    : fullMealBudget;

  let score = 62;
  const reasons = [];

  const pDensity = dish.kcal > 0 ? (dish.p / dish.kcal) * 100 : 0;

  if (dish.kcal <= 35 && dish.p === 0) {
    score = slot === "snack" ? 90 : 72;
    reasons.push("0 แคลอรี่ ไม่ทำให้อ้วน เหมาะดื่มคู่กับมื้อหลัก");
  } else {
    // 1. Protein density evaluation
    if (pDensity >= 7.5 || dish.p >= (dish.isTrayPortion ? 16 : budgetProtein)) {
      score += 22;
      reasons.push(`โปรตีนเด่น (${dish.p}g) ช่วยอิ่มนานและรักษากล้ามเนื้อ`);
    } else if (pDensity >= 5.0) {
      score += 10;
      reasons.push(`โปรตีนระดับปานกลาง (${dish.p}g)`);
    } else {
      score -= 14;
      reasons.push(`โปรตีนค่อนข้างน้อย (${dish.p}g) ควรจับคู่กับข้าวโปรตีนสูง/ไข่ต้ม`);
    }

    // 2. Calorie fit
    const diff = dish.kcal - dishBudget;
    if (state.goal === "lose_fat") {
      if (dish.kcal <= dishBudget + 35) {
        score += 16;
        reasons.push(
          dish.isTrayPortion
            ? `แคลอรี่กำลังดี (${dish.kcal} kcal/กับข้าว 1 อย่าง)`
            : `พลังงาน (${dish.kcal} kcal) อยู่ในงบมื้อนี้ (${fullMealBudget} kcal)`
        );
      } else if (diff <= 110) {
        score -= 8;
        reasons.push(`พลังงานค่อนข้างสูง (${dish.kcal} kcal) ควรตักไม่เอาน้ำผัด/ลดข้าว`);
      } else {
        score -= 26;
        reasons.push(`พลังงานสูงมาก (${dish.kcal} kcal) เสี่ยงทำแคลอรี่เกินเป้า`);
      }
    } else if (state.goal === "build_muscle") {
      if (dish.p >= (dish.isTrayPortion ? 16 : 26) && !dish.isHeavyFat) {
        score += 18;
        reasons.push("โปรตีนและพลังงานดี เหมาะสำหรับสายสร้างกล้ามเนื้อ");
      } else if (dish.isHeavyFat) {
        score -= 14;
        reasons.push("แคลอรี่เยอะจากไขมันมากกว่าโปรตีน");
      }
    } else {
      if (Math.abs(diff) <= 100) {
        score += 14;
        reasons.push(`แคลอรี่สมดุล (${dish.kcal} kcal)`);
      } else if (diff > 130) {
        score -= 18;
        reasons.push(`แคลอรี่สูงกว่างบแนะนำ (+${diff} kcal)`);
      }
    }

    // 3. Fat penalty / reward
    if (dish.isHeavyFat) {
      score -= 20;
      reasons.push(`ไขมันสูง (${dish.f}g) จากการทอด/ติดมัน/กะทิ`);
    } else if (dish.f <= (dish.isTrayPortion ? 9 : 12)) {
      score += 10;
      reasons.push("ไขมันต่ำ คลีนและย่อยง่าย");
    }
  }

  score = clamp(Math.round(score), 15, 98);

  let tier = "good";
  let badge = "✅ เลือกทานได้";
  if (score >= 82) {
    tier = "best";
    badge = "🥇 แนะนำที่สุด";
  } else if (score >= 66) {
    tier = "good";
    badge = "✅ เลือกทานได้";
  } else if (score >= 48) {
    tier = "warn";
    badge = "⚠️ พอทานได้ (ตักระวัง)";
  } else {
    tier = "avoid";
    badge = "❌ ควรเลี่ยงวันนี้";
  }

  return {
    ...dish,
    score,
    tier,
    badge,
    budgetKcal: fullMealBudget,
    budgetProtein,
    activeTip: isTrayMode ? dish.trayHack : dish.hack,
    reasonText: reasons.slice(0, 2).join(" • ")
  };
}

function renderCanteenResults(plan) {
  const container = document.getElementById("canteenResults");
  if (!container) return;

  const rawText = state.canteenInput || "";
  const slot = state.canteenSlot || "lunch";
  const style = state.canteenStyle || "tray";
  const isTray = style === "tray";
  const slotNames = {
    breakfast: "มื้อเช้า",
    lunch: "มื้อเที่ยง",
    pre_workout: "ก่อนออกกำลังกาย",
    post_workout: "หลังออกกำลังกาย",
    dinner: "มื้อเย็น"
  };

  const items = parseCanteenMenuText(rawText);
  if (!items.length) {
    container.innerHTML = `
      <div class="canteen-budget-bar">
        <span>💡 พิมพ์เมนูที่มีวันนี้ (คั่นด้วยเว้นวรรคได้เลย เช่น <code>ลาบหมู ต้มจืด ผัดกะเพราหน่อไม้ น้ำพริกปลาทู</code>) หรือกดปุ่ม <strong>ตัวอย่าง</strong> ด้านบน ระบบจะคัดคู่เมนูที่ดีที่สุดให้ทันที</span>
      </div>
    `;
    return;
  }

  const analyzed = items
    .map((name) => scoreDishForPlan(estimateThaiDish(name, style), plan, slot, style))
    .sort((a, b) => b.score - a.score);

  const top = analyzed[0];
  const avoidList = analyzed.filter((d) => d.tier === "avoid");

  // In Tray mode with >= 2 tray dishes, recommend the Best 2-Dish Combo + Rice!
  const trayDishes = analyzed.filter((d) => d.isTrayPortion);
  const canSuggestCombo = isTray && trayDishes.length >= 2;
  let comboObj = null;
  if (canSuggestCombo) {
    const d1 = trayDishes[0];
    const d2 = trayDishes[1];
    const riceLadles = state.goal === "build_muscle" ? 2 : (state.goal === "lose_fat" ? 1 : 1.5);
    const riceKcal = Math.round(riceLadles * 130);
    const riceP = Math.round(riceLadles * 2.5);
    const riceC = Math.round(riceLadles * 28);
    comboObj = {
      name: `ข้าวสวย ${riceLadles} ทัพพี + ${d1.name} + ${d2.name}`,
      d1, d2, riceLadles,
      kcal: riceKcal + d1.kcal + d2.kcal,
      p: riceP + d1.p + d2.p,
      c: riceC + d1.c + d2.c,
      f: d1.f + d2.f,
      tip: `คุมปริมาณข้าว ${riceLadles} ทัพพี • ชี้ขอตักเฉพาะเนื้อและผักจากด้านบนถาด ไม่ราดน้ำผัด/น้ำแกงท่วมข้าว (ถ้าโปรตีนยังน้อยหยิบไข่ต้ม 1 ฟองเพิ่มได้เลย)`
    };
  }

  const topBannerHtml = comboObj
    ? `
      <div class="canteen-top-pick">
        <div style="flex:1;min-width:260px;">
          <span class="eyebrow eyebrow--light">🍛 ชุด "ข้าวราดแกง 2 อย่าง" ที่แนะนำที่สุด (ปรับสูตรปรุงไม่ได้)</span>
          <h3>${escapeHtml(comboObj.name)}</h3>
          <p>
            รวมประมาณ <strong class="num">${comboObj.kcal} kcal</strong>
            (โปรตีน <strong class="num">${comboObj.p}g</strong> • คาร์บ <strong class="num">${comboObj.c}g</strong> • ไขมัน <strong class="num">${comboObj.f}g</strong>)
          </p>
          <p style="margin-top:6px;">
            🍽️ <strong>วิธีจัดการกับข้าวถาดหน้างาน:</strong> ${escapeHtml(comboObj.tip)}
          </p>
          ${avoidList.length ? `<p style="margin-top:6px;color:#fca5a5;">⚠️ ถาดที่ควรเลี่ยงวันนี้: ${avoidList.map((a) => escapeHtml(a.name)).join(", ")}</p>` : ""}
        </div>
        <button type="button" class="btn btn-white" id="pickTrayComboBtn">✅ เลือกชุด 2 อย่างนี้ลง${slotNames[slot]}</button>
      </div>
    `
    : `
      <div class="canteen-top-pick">
        <div style="flex:1;min-width:260px;">
          <span class="eyebrow eyebrow--light">🥇 ตัวเลือกที่ดีที่สุดสำหรับคุณวันนี้</span>
          <h3>${escapeHtml(top.name)} <span class="num" style="font-size:0.95rem;opacity:0.85;">(${top.score}/100 คะแนน)</span></h3>
          <p>${escapeHtml(top.reasonText)} — <strong>${isTray ? "วิธีกิน:" : "วิธีสั่ง:"}</strong> ${escapeHtml(top.activeTip)}</p>
          ${avoidList.length ? `<p style="margin-top:6px;color:#fca5a5;">⚠️ เมนูที่ควรเลี่ยงวันนี้: ${avoidList.map((a) => escapeHtml(a.name)).join(", ")}</p>` : ""}
        </div>
        <button type="button" class="btn btn-white" data-pick-canteen="0">✅ เลือกเมนูนี้ลง${slotNames[slot]}</button>
      </div>
    `;

  const tipPrefix = isTray ? "🍽️ วิธีตัก & กิน (ปรับสูตรไม่ได้):" : "🗣️ ทริคสั่งแม่ค้า:";

  container.innerHTML = `
    <div class="canteen-budget-bar">
      <div>
        🎯 งบประมาณสำหรับ <strong>${slotNames[slot]}</strong>:
        <strong class="num text-emerald">~${formatNum(top.budgetKcal)} kcal</strong>
        (โปรตีน <strong class="num">~${top.budgetProtein}g</strong>)
        ${isTray ? `<span class="muted"> • แสดงค่าพลังงานต่อ <strong>กับข้าว 1 ถาด</strong> (ยังไม่รวมข้าว)</span>` : ""}
      </div>
      <span class="badge badge--emerald">แยกวิเคราะห์แล้ว ${analyzed.length} เมนู</span>
    </div>

    ${topBannerHtml}

    <div class="canteen-list">
      ${analyzed.map((d, idx) => `
        <div class="canteen-item ${idx < (canSuggestCombo ? 2 : 1) && d.score >= 70 ? "canteen-item--best" : ""} ${d.tier === "avoid" ? "canteen-item--avoid" : ""}">
          <div class="canteen-item-top">
            <div>
              <div class="canteen-item-name">${idx + 1}. ${escapeHtml(d.name)}</div>
              <span class="muted" style="font-size:0.74rem;">${escapeHtml(d.category)}</span>
            </div>
            <span class="canteen-score canteen-score--${d.tier}">${d.badge} • ${d.score}</span>
          </div>
          <div class="canteen-macros-line">
            <span class="spec-pill num">${d.kcal} kcal${d.isTrayPortion ? "/อย่าง" : ""}</span>
            <span class="spec-pill num text-emerald">โปรตีน ${d.p}g</span>
            <span class="spec-pill num text-blue">คาร์บ ${d.c}g</span>
            <span class="spec-pill num text-amber">ไขมัน ${d.f}g</span>
          </div>
          <p class="canteen-reason">${escapeHtml(d.reasonText)}</p>
          <div class="canteen-hack">${tipPrefix} ${escapeHtml(d.activeTip)}</div>
          <div class="canteen-item-foot">
            <span class="muted" style="font-size:0.75rem;">${d.notes.slice(0, 2).join(" • ") || "ประเมินจากสูตรอาหารไทยมาตรฐาน"}</span>
            <button type="button" class="btn btn-outline btn-sm" data-pick-canteen="${idx}">+ ใส่ลง${slotNames[slot]}</button>
          </div>
        </div>
      `).join("")}
    </div>
  `;

  if (comboObj) {
    const comboBtn = document.getElementById("pickTrayComboBtn");
    if (comboBtn) {
      comboBtn.addEventListener("click", () => {
        state.customMeals = state.customMeals || {};
        state.customMeals[slot] = {
          name: comboObj.name,
          desc: `ชุดข้าวราดแกง 2 อย่างที่คัดแล้วเหมาะกับเป้า${plan.goalMeta.short}`,
          kcal: comboObj.kcal,
          p: comboObj.p,
          c: comboObj.c,
          f: comboObj.f,
          tip: comboObj.tip
        };
        const nowPlan = calculatePlan();
        renderNutritionTab(nowPlan);
        renderDailyScheduleTab(nowPlan);
        saveState();
        showToast(`เพิ่มชุดข้าวราด 2 อย่างลงใน${slotNames[slot]}แล้ว!`);
      });
    }
  }

  container.querySelectorAll("[data-pick-canteen]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.pickCanteen);
      const chosen = analyzed[idx];
      if (!chosen) return;
      state.customMeals = state.customMeals || {};
      const addRice = chosen.isTrayPortion;
      const riceKcal = addRice ? 195 : 0;
      const riceP = addRice ? 4 : 0;
      const riceC = addRice ? 42 : 0;

      state.customMeals[slot] = {
        name: addRice ? `ข้าวสวย 1.5 ทัพพี + ${chosen.name}` : chosen.name,
        desc: `${chosen.category} — ${chosen.reasonText}`,
        kcal: chosen.kcal + riceKcal,
        p: chosen.p + riceP,
        c: chosen.c + riceC,
        f: chosen.f,
        tip: `${tipPrefix} ${chosen.activeTip}`
      };
      const nowPlan = calculatePlan();
      renderNutritionTab(nowPlan);
      renderDailyScheduleTab(nowPlan);
      saveState();
      showToast(`เพิ่ม "${chosen.name}" ลงใน${slotNames[slot]}แล้ว!`);
    });
  });
}

/* ================= TIMELINE & RESULTS TAB ================= */
function renderTimelineTab(plan) {
  const startW = plan.weight;
  const endW = Math.abs(plan.deltaKg) >= 1
    ? plan.targetWeight
    : Number((startW + plan.weeklyRate * plan.weeks).toFixed(1));

  document.getElementById("chartSubtitle").textContent =
    `จาก ${startW.toFixed(1)} กก. → ประมาณ ${endW.toFixed(1)} กก. ภายใน ${plan.weeks} สัปดาห์ (~${Math.max(1, Math.round(plan.weeks / 4.3))} เดือน)`;
  document.getElementById("paceBadge").textContent = plan.paceText;

  renderProjectionChart(startW, endW, plan.weeks);
  renderWeekly7DayChart(plan);
  renderFormulaAndAdaptiveCoach(plan, startW, endW);

  // Outcome summary card
  const fatChangeText = state.goal === "build_muscle"
    ? "มวลกล้ามเนื้อเพิ่มชัดเจน + รอบอก/ไหล่/ก้นขยายแน่นขึ้น"
    : `รอบเอวลดลงประมาณ ${clamp(Math.round(Math.abs(startW - endW) * 1.1), 2, 12)}–${clamp(Math.round(Math.abs(startW - endW) * 1.4), 4, 15)} ซม.`;

  document.getElementById("outcomeSummaryCard").innerHTML = `
    <h3>🎯 สรุปผลลัพธ์ที่คาดว่าจะได้</h3>
    <p class="muted small">เมื่อทำตามแผน ${plan.daysPerWeek} วัน/สัปดาห์ และคุมอาหารสม่ำเสมอ</p>
    <div class="outcome-list">
      <div class="outcome-row">
        <span class="outcome-icon">⏳</span>
        <div>
          <strong>ระยะเวลารวมประมาณ ${plan.weeks} สัปดาห์</strong>
          <span>เฉลี่ย ${Math.max(1, (plan.weeks / 4.3).toFixed(1))} เดือน (อัตราปลอดภัย ไม่โยโย่)</span>
        </div>
      </div>
      <div class="outcome-row">
        <span class="outcome-icon">📏</span>
        <div>
          <strong>สัดส่วนและรูปร่าง</strong>
          <span>${fatChangeText} เข้าใกล้ทรงหุ่น "${plan.physique.name}"</span>
        </div>
      </div>
      <div class="outcome-row">
        <span class="outcome-icon">⚡</span>
        <div>
          <strong>พละกำลังและสุขภาพภายใน</strong>
          <span>นอนหลับลึกขึ้น ไม่เหนื่อยง่าย ลดปวดหลัง/บ่า และอัตราเผาผลาญพื้นฐานดีขึ้น</span>
        </div>
      </div>
      <div class="outcome-row">
        <span class="outcome-icon">🛡️</span>
        <div>
          <strong>ความยั่งยืนระยะยาว</strong>
          <span>ปรับให้เข้ากับชีวิต${state.lifestyle === "busy" ? "คนทำงานเวลาน้อย" : "คนมีเวลาจัดเต็ม"} จึงทำต่อได้จริงหลังจบโปรแกรม</span>
        </div>
      </div>
    </div>
  `;

  // Phase Milestones
  const w1 = Math.max(2, Math.round(plan.weeks * 0.2));
  const w2 = Math.max(4, Math.round(plan.weeks * 0.45));
  const w3 = Math.max(8, Math.round(plan.weeks * 0.75));
  const w4 = plan.weeks;

  const isBulk = state.goal === "build_muscle";
  const milestones = [
    {
      phase: `สัปดาห์ที่ 1–${w1}`,
      title: "ช่วงปรับตัว & ระบบประสาทตื่นตัว",
      desc: "ร่างกายเริ่มคุ้นชินกับท่าฝึกและตารางกิน อาการบวมน้ำลดลง รู้สึกกระปรี้กระเปร่าและหลับดีขึ้นชัดเจน",
      stat: isBulk ? "แรงยกเวทเพิ่ม +10–15%" : "ตัวเบาลง บวมน้ำลด 0.8–1.5 กก."
    },
    {
      phase: `สัปดาห์ที่ ${w1 + 1}–${w2}`,
      title: "เริ่มเห็นความเปลี่ยนแปลงในกระจก",
      desc: "คนรอบข้างเริ่มทักว่าดูเฟิร์มขึ้น กางเกงหลวมลงหรือเสื้อเริ่มฟิตช่วงไหล่-อก พละกำลังตอนฝึกดีขึ้นมาก",
      stat: isBulk ? "กล้ามเนื้อเริ่มแน่นขึ้น +1–1.5 กก." : `น้ำหนักลดลงราว ${(Math.abs(startW - endW) * 0.4).toFixed(1)} กก.`
    },
    {
      phase: `สัปดาห์ที่ ${w2 + 1}–${w3}`,
      title: "จุดเปลี่ยนรูปร่าง (Visible Transformation)",
      desc: "ลายกล้ามเนื้อและเส้นเอวเริ่มชัดเจน ไขมันดื้อตามหน้าท้อง/ต้นแขนลดลงชัดเจน การคุมอาหารกลายเป็นนิสัย",
      stat: isBulk ? "รูปทรงกล้ามเนื้อชัดขึ้นชัดเจน" : `น้ำหนักลดลงราว ${(Math.abs(startW - endW) * 0.75).toFixed(1)} กก.`
    },
    {
      phase: `สัปดาห์ที่ ${w3 + 1}–${w4}`,
      title: `บรรลุเป้าหมาย${formatPhysiqueLabel(plan.physique.name.split(" ")[0])}`,
      desc: "สัดส่วนเข้าที่ สุขภาพและระบบเผาผลาญแข็งแรง พร้อมเข้าสู่โหมด Maintenance รักษาหุ่นสวยได้ตลอดไป",
      stat: `เข้าใกล้เป้าหมาย ${endW.toFixed(1)} กก. สำเร็จ!`
    }
  ];

  document.getElementById("milestonesGrid").innerHTML = milestones.map((m) => `
    <div class="milestone-card">
      <span class="milestone-phase">${m.phase}</span>
      <h4>${m.title}</h4>
      <p>${m.desc}</p>
      <div class="milestone-stat">✨ ${m.stat}</div>
    </div>
  `).join("");

  renderCheckinList();
}

function renderWeekly7DayChart(plan) {
  const card = document.getElementById("weekly7DayChartCard");
  if (!card) return;

  const weekOffset = Number(state.dailyWeekOffset) || 0;
  const weekDates = getRealWeekDates(weekOffset);
  const todayIso = toLocalIsoDate(new Date());
  const doneWorkoutDates = new Set((state.workoutHistory || []).map((h) => h.date));

  const dayData = weekDates.map((d) => {
    const shift = getShiftForDate(d.iso, d.dayIdx);
    const built = buildDailyTimelineSteps(d, shift, plan, todayIso);
    const totalSteps = built.steps.length || 7;
    let doneSteps = 0;
    built.steps.forEach((st) => {
      const k = `${d.iso}_${st.key}`;
      if (state.dailyChecks && state.dailyChecks[k]) doneSteps++;
    });
    const workoutDone = doneWorkoutDates.has(d.iso) || Boolean(state.dailyChecks && state.dailyChecks[`${d.iso}_workout`]);
    if (workoutDone && doneSteps === 0) doneSteps = 1;
    const pct = Math.min(100, Math.round((doneSteps / totalSteps) * 100));
    return {
      ...d,
      shift,
      doneSteps,
      totalSteps,
      pct,
      workoutDone,
      isToday: d.iso === todayIso
    };
  });

  const avgPct = Math.round(dayData.reduce((a, b) => a + b.pct, 0) / 7);
  const workoutsCompleted = dayData.filter((d) => d.workoutDone).length;
  const rangeTitle = `${weekDates[0].dateNum} ${weekDates[0].monthShort} – ${weekDates[6].dateNum} ${weekDates[6].monthShort} ${weekDates[6].yearTh}`;

  // Build crisp SVG 7-day bar chart
  const W = 680, H = 240;
  const padL = 44, padR = 20, padT = 34, padB = 46;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const colW = plotW / 7;
  const barW = Math.min(48, colW * 0.56);

  const mapY = (pct) => padT + plotH - (pct / 100) * plotH;
  const target80Y = mapY(80);

  const barsSvg = dayData.map((d, idx) => {
    const cx = padL + colW * idx + colW / 2;
    const bx = cx - barW / 2;
    const visualPct = Math.max(4, d.pct); // tiny visible baseline when 0%
    const bh = (visualPct / 100) * plotH;
    const by = padT + plotH - bh;
    const fill = d.pct >= 70 || d.workoutDone
      ? "#059669"
      : (d.pct > 0 ? "#2563EB" : "#E2E8F0");
    const pctTextY = Math.max(16, by - 8);

    return `
      <g>
        ${d.isToday ? `<rect x="${(cx - colW * 0.44).toFixed(1)}" y="${padT - 8}" width="${(colW * 0.88).toFixed(1)}" height="${plotH + 14}" rx="10" fill="#ECFDF5" opacity="0.65" />` : ""}
        <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="8" fill="${fill}" />
        <text x="${cx.toFixed(1)}" y="${pctTextY.toFixed(1)}" text-anchor="middle" fill="${d.pct > 0 ? "#0F172A" : "#94A3B8"}" font-size="11" font-weight="700" font-family="Outfit, sans-serif">${d.pct}%</text>
        ${d.workoutDone ? `<text x="${cx.toFixed(1)}" y="${Math.max(12, pctTextY - 12).toFixed(1)}" text-anchor="middle" fill="#059669" font-size="10" font-weight="700" font-family="Prompt, sans-serif">✓ ฝึกแล้ว</text>` : ""}
        <text x="${cx.toFixed(1)}" y="${H - 24}" text-anchor="middle" fill="${d.isToday ? "#059669" : "#0F172A"}" font-size="11.5" font-weight="${d.isToday ? "700" : "600"}" font-family="Prompt, sans-serif">${d.dowShort} ${d.dateNum}</text>
        <text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#64748B" font-size="9.5" font-family="Prompt, sans-serif">${d.doneSteps}/${d.totalSteps} ช่วง</text>
      </g>
    `;
  }).join("");

  card.innerHTML = `
    <div class="card-header-inline">
      <div>
        <span class="step-badge">📊 7-DAY PLAN TRACKER</span>
        <h3>กราฟความสม่ำเสมอตามแผน 7 วัน (${rangeTitle})</h3>
        <p class="muted small">คำนวณสดจากการติ๊กเช็คแต่ละช่วงเวลาในหน้า <strong>📅 แผนรายวัน</strong> และประวัติฝึกซ้อมจริง</p>
      </div>
      <div class="weekly-chart-stats">
        <span class="badge badge--emerald num">เฉลี่ยสัปดาห์นี้ ${avgPct}%</span>
        <span class="badge badge--blue num">🏋️ ฝึกแล้ว ${workoutsCompleted} / ${plan.daysPerWeek} วัน</span>
        <button type="button" class="btn btn-outline btn-sm" id="jumpDailyFrom7DayChart">📅 ไปติ๊กแผนวันนี้ →</button>
      </div>
    </div>
    <div class="chart-legend">
      <span class="legend-item"><span class="legend-line" style="background:#059669;"></span> ทำครบเกณฑ์ / ฝึกแล้ว</span>
      <span class="legend-item"><span class="legend-line" style="background:#2563EB;"></span> กำลังทำตามแผน</span>
      <span class="legend-item"><span class="legend-line" style="background:#EA580C;"></span> เส้นเป้าเห็นผลจริง (80%)</span>
    </div>
    <div class="weekly-chart-svg-wrap">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟความสม่ำเสมอตามแผน 7 วัน">
        ${[0, 25, 50, 75, 100].map((v) => `
          <line x1="${padL}" y1="${mapY(v).toFixed(1)}" x2="${W - padR}" y2="${mapY(v).toFixed(1)}" stroke="#E2E8F0" stroke-dasharray="4 4" />
          <text x="${padL - 8}" y="${(mapY(v) + 4).toFixed(1)}" text-anchor="end" fill="#64748B" font-size="10.5" font-family="Outfit, sans-serif">${v}%</text>
        `).join("")}

        <line x1="${padL}" y1="${target80Y.toFixed(1)}" x2="${W - padR}" y2="${target80Y.toFixed(1)}" stroke="#EA580C" stroke-width="1.8" stroke-dasharray="6 4" />
        <text x="${W - padR}" y="${(target80Y - 5).toFixed(1)}" text-anchor="end" fill="#C2410C" font-size="10" font-weight="600" font-family="Prompt, sans-serif">เป้าเห็นผล 80%</text>

        ${barsSvg}
      </svg>
    </div>
  `;

  const jumpBtn = document.getElementById("jumpDailyFrom7DayChart");
  if (jumpBtn) {
    jumpBtn.addEventListener("click", () => switchTab("daily"));
  }
}

function get7DayAdherenceStats(plan) {
  const weekOffset = Number(state.dailyWeekOffset) || 0;
  const weekDates = getRealWeekDates(weekOffset);
  const todayIso = toLocalIsoDate(new Date());
  const doneWorkoutDates = new Set((state.workoutHistory || []).map((h) => h.date));

  let totalAllSteps = 0;
  let doneAllSteps = 0;
  let totalMealSteps = 0;
  let doneMealSteps = 0;
  let workoutsDone = 0;

  weekDates.forEach((d) => {
    const shift = getShiftForDate(d.iso, d.dayIdx);
    const built = buildDailyTimelineSteps(d, shift, plan, todayIso);
    const isW = doneWorkoutDates.has(d.iso) || Boolean(state.dailyChecks && state.dailyChecks[`${d.iso}_workout`]);
    if (isW) workoutsDone++;

    built.steps.forEach((st) => {
      totalAllSteps++;
      const checked = Boolean(state.dailyChecks && state.dailyChecks[`${d.iso}_${st.key}`]) || (st.isWorkoutStep && isW);
      if (checked) doneAllSteps++;
      if (st.mealSlotKey) {
        totalMealSteps++;
        if (checked) doneMealSteps++;
      }
    });
  });

  const adherencePct = totalAllSteps > 0 ? Math.round((doneAllSteps / totalAllSteps) * 100) : 0;
  const mealAdherencePct = totalMealSteps > 0 ? Math.round((doneMealSteps / totalMealSteps) * 100) : 0;

  const resolvedMeals = getResolvedDaily5Meals(plan, 0, true);
  const mealKcal = resolvedMeals.totals.kcal;
  const mealProtein = resolvedMeals.totals.p;
  const mealDiffFromTarget = mealKcal - plan.targetCalories;

  // Estimate real weekly energy balance from actual 5-meal plan & completed workouts this week
  const avgBurnPerSession = state.lifestyle === "flexible" ? 360 : 250;
  const baseNoWorkoutTdee = Math.round(plan.bmr * (Number(state.activity) || 1.375));
  const actualWeeklyTdee = baseNoWorkoutTdee * 7 + workoutsDone * avgBurnPerSession;
  const actualWeeklyIntake = mealKcal * 7;
  const weeklyBalanceKcal = actualWeeklyIntake - actualWeeklyTdee;
  const estKgPerWeekFromPlan = Number((weeklyBalanceKcal / 7700).toFixed(2));

  return {
    adherencePct,
    mealAdherencePct,
    doneMealSteps,
    totalMealSteps,
    workoutsDone,
    targetWorkouts: plan.daysPerWeek,
    mealKcal,
    mealProtein,
    mealDiffFromTarget,
    weeklyBalanceKcal,
    estKgPerWeekFromPlan
  };
}

function renderFormulaAndAdaptiveCoach(plan, startW, endW) {
  // 1. Transparent formula explanation
  const formulaEl = document.getElementById("formulaNote");
  if (formulaEl) {
    const absDelta = Math.abs(plan.actualDelta);
    const weeklyKcal = absDelta * 7;
    const theoryKgWk = (weeklyKcal / 7700).toFixed(2);
    formulaEl.innerHTML = `
      <strong>📐 ที่มาของตัวเลข ${plan.weeks} สัปดาห์ (ประมาณการทางทฤษฎี):</strong>
      ไขมัน 1 กก. ≈ พลังงานสะสม <strong>7,700 kcal</strong> • แผนนี้แคลอรี่ต่างจาก TDEE วันละ <strong>${plan.actualDelta > 0 ? "+" : ""}${plan.actualDelta} kcal</strong> (≈ ${formatNum(weeklyKcal)} kcal/สัปดาห์ ≈ <strong>${theoryKgWk} กก./สัปดาห์</strong>)
      <br/><span class="muted">💡 ระบบวิเคราะห์ด้านล่างจะคำนวณผลลัพธ์จริงจาก <strong>การกิน 5 มื้อ + แผน 7 วัน + น้ำหนักที่ชั่งจริง</strong> ควบคู่กัน</span>
    `;
  }

  // 2. Adaptive Reality Check Coach (Eating + 7-Day Plan + Real Scale Weight)
  const coachEl = document.getElementById("adaptiveCoachCard");
  if (!coachEl) return;

  const stats7 = get7DayAdherenceStats(plan);
  const sorted = [...(state.checkins || [])].sort((a, b) => a.date.localeCompare(b.date));
  const calAdj = Number(state.calorieCalibration) || 0;
  const isLosingGoal = state.goal === "lose_fat" || endW < startW;

  // Optional scale weight metrics if >= 2 weigh-ins exist
  let hasWeighIns = sorted.length >= 2;
  let actualDelta = 0, actualRate = 0, daysElapsed = 0;
  if (hasWeighIns) {
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    daysElapsed = Math.max(1, Math.round((new Date(last.date) - new Date(first.date)) / 86400000));
    const weeksElapsed = Math.max(0.5, daysElapsed / 7);
    actualDelta = Number((last.weight - first.weight).toFixed(1));
    actualRate = Number((actualDelta / weeksElapsed).toFixed(2));
  }

  let statusBadge = "badge--emerald";
  let statusTitle = "✅ การกิน & แผน 7 วันมาถูกทาง!";
  let boxClass = "adaptive-action-box--ok";
  let coachMsg = "";
  let suggestedAdj = 0;
  let actionHeadline = "";

  const mealGapStr = stats7.mealDiffFromTarget === 0
    ? "ตรงเป้าพอดี"
    : `${stats7.mealDiffFromTarget > 0 ? "+" : ""}${stats7.mealDiffFromTarget} kcal`;

  // Priority Diagnosis combining Eating (5 meals) + 7-Day Adherence + Real Scale Weight
  if (isLosingGoal && stats7.mealDiffFromTarget > 150) {
    statusBadge = "badge--amber";
    boxClass = "adaptive-action-box--warn";
    statusTitle = "🍽️ เมนู 5 มื้อตอนนี้แคลอรี่เกินเป้า";
    coachMsg = `รวมเมนู 5 มื้อในหน้าคุมอาหารอยู่ที่ ${formatNum(stats7.mealKcal)} kcal (เกินเป้า ${mealGapStr}) คู่กับการฝึกสัปดาห์นี้ ${stats7.workoutsDone}/${stats7.targetWorkouts} วัน ทำให้คาดการณ์การเปลี่ยนแปลงอยู่ที่ ${stats7.estKgPerWeekFromPlan > 0 ? "+" : ""}${stats7.estKgPerWeekFromPlan} กก./สัปดาห์ แนะนำสลับเมนูให้แคลอรี่กลับมาใกล้ ${formatNum(plan.targetCalories)} kcal`;
    actionHeadline = `สลับเมนูในหน้า 'คุมอาหาร' เพื่อลดส่วนเกิน ${stats7.mealDiffFromTarget} kcal/วัน หรือปรับเป้าหมายแคลอรี่`;
    suggestedAdj = 0;
  } else if (stats7.workoutsDone < Math.max(1, stats7.targetWorkouts - 1) && stats7.adherencePct < 60) {
    statusBadge = "badge--blue";
    boxClass = "adaptive-action-box";
    statusTitle = "📅 กำลังเก็บความสม่ำเสมอแผน 7 วัน";
    coachMsg = `จากการกิน 5 มื้อ (${formatNum(stats7.mealKcal)} kcal • โปรตีน ${stats7.mealProtein}g) และการทำแผน 7 วันตอนนี้ (${stats7.adherencePct}% • ฝึกแล้ว ${stats7.workoutsDone}/${stats7.targetWorkouts} วัน • กินตามแผน ${stats7.doneMealSteps}/${stats7.totalMealSteps} มื้อ) คาดว่าจะเปลี่ยนประมาณ ${stats7.estKgPerWeekFromPlan > 0 ? "+" : ""}${stats7.estKgPerWeekFromPlan} กก./สัปดาห์ — หากทำครบ ${stats7.targetWorkouts} วันและติ๊กแผนเกิน 80% จะเห็นผลไวขึ้นชัดเจน!`;
    actionHeadline = `ยังไม่ต้องรีบลดแคลอรี่ — โฟกัสฝึกให้ครบ ${stats7.targetWorkouts} วัน และทำตามแผน 7 วันให้เกิน 80% ก่อนครับ`;
    suggestedAdj = 0;
  } else if (hasWeighIns && isLosingGoal && actualRate > -0.2) {
    statusBadge = "badge--amber";
    boxClass = "adaptive-action-box--warn";
    statusTitle = "⚠️ ทำตามแผนดีแล้ว แต่น้ำหนักจริงลงช้า (ควรปรับจูน)";
    coachMsg = `คุณทำตามแผน 7 วันได้ ${stats7.adherencePct}% (ฝึก ${stats7.workoutsDone}/${stats7.targetWorkouts} วัน) และกินวันละ ${formatNum(stats7.mealKcal)} kcal แต่น้ำหนักจริง ${daysElapsed} วันที่ผ่านมาเปลี่ยน ${actualDelta} กก. (${actualRate} กก./สัปดาห์) แสดงว่า TDEE จริงต่ำกว่าสูตร แนะนำปรับลดแคลอรี่ลง -150 kcal/วัน`;
    suggestedAdj = -150;
    actionHeadline = `ปรับเป้าหมายแคลอรี่จาก ${formatNum(plan.targetCalories)} → ${formatNum(plan.targetCalories - 150)} kcal/วัน เพื่อให้ลดได้ตรงกราฟ`;
  } else if (hasWeighIns && isLosingGoal && actualRate < -0.95) {
    statusBadge = "badge--blue";
    boxClass = "adaptive-action-box--warn";
    statusTitle = "🚀 ลดไวกว่าแผน (ระวังเสียกล้ามเนื้อ)";
    coachMsg = `ทำแผน 7 วันได้ ${stats7.adherencePct}% และน้ำหนักจริงลงเร็วมาก (${actualRate} กก./สัปดาห์) แนะนำเติมแคลอรี่ +150 kcal (เน้นโปรตีน/คาร์บ) เพื่อไม่ให้โหยและรักษามวลกล้ามเนื้อ`;
    suggestedAdj = 150;
    actionHeadline = `เพิ่มเป้าหมายแคลอรี่เป็น ${formatNum(plan.targetCalories + 150)} kcal/วัน เพื่อลดอย่างยั่งยืน`;
  } else if (state.goal === "build_muscle" && (stats7.estKgPerWeekFromPlan < 0.08 || (hasWeighIns && actualRate < 0.1))) {
    statusBadge = "badge--amber";
    boxClass = "adaptive-action-box--warn";
    statusTitle = "💪 พลังงานยังไม่พอสำหรับเพิ่มกล้ามเนื้อ";
    coachMsg = `จากการกิน 5 มื้อ (${formatNum(stats7.mealKcal)} kcal) และฝึก ${stats7.workoutsDone}/${stats7.targetWorkouts} วัน พลังงานสุทธิยังไม่เกินพอสร้างกล้าม แนะนำเพิ่มแคลอรี่ +150 kcal/วัน (เช่น เพิ่มข้าว 1 ทัพพี หรือกล้วย+นม)`;
    suggestedAdj = 150;
    actionHeadline = `ปรับเป้าหมายแคลอรี่จาก ${formatNum(plan.targetCalories)} → ${formatNum(plan.targetCalories + 150)} kcal/วัน`;
  } else {
    statusBadge = "badge--emerald";
    boxClass = "adaptive-action-box--ok";
    statusTitle = "✅ การกิน 5 มื้อ & แผน 7 วันสมดุลยอดเยี่ยม!";
    coachMsg = `การกิน 5 มื้ออยู่ที่ ${formatNum(stats7.mealKcal)} kcal (โปรตีน ${stats7.mealProtein}g) ร่วมกับแผน 7 วัน (${stats7.adherencePct}% • ฝึก ${stats7.workoutsDone}/${stats7.targetWorkouts} วัน) คำนวณอัตราเปลี่ยนแปลงได้ประมาณ ${stats7.estKgPerWeekFromPlan > 0 ? "+" : ""}${stats7.estKgPerWeekFromPlan} กก./สัปดาห์${hasWeighIns ? ` (น้ำหนักจริงที่ชั่งเปลี่ยน ${actualDelta > 0 ? "+" : ""}${actualDelta} กก.)` : ""} — ทำต่อตามแผนนี้ได้เลย!`;
    actionHeadline = `คงเป้าหมาย ${formatNum(plan.targetCalories)} kcal/วัน และรักษาความสม่ำเสมอแผน 7 วันให้เกิน 80%`;
  }

  const remainingKg = Math.abs(endW - (hasWeighIns ? sorted[sorted.length - 1].weight : startW));
  const effRate = Math.abs(stats7.estKgPerWeekFromPlan) >= 0.15
    ? Math.abs(stats7.estKgPerWeekFromPlan)
    : Math.abs(plan.weeklyRate || 0.4);
  const estWeeksFromPlan = clamp(Math.round(remainingKg / Math.max(0.15, effRate)), 1, 52);

  coachEl.innerHTML = `
    <div class="adaptive-grid">
      <div>
        <span class="badge ${statusBadge}" style="margin-bottom:8px;">${statusTitle}</span>
        <h3 style="margin-bottom:6px;">ผลวิเคราะห์จากการกิน 5 มื้อ & แผน 7 วันของคุณ</h3>
        <p class="small" style="color:var(--ink-2);">${coachMsg}</p>
        <div class="adaptive-metrics">
          <div class="adaptive-metric-box">
            <span>การกิน 5 มื้อ (เทียบเป้า)</span>
            <strong>${formatNum(stats7.mealKcal)} kcal</strong>
            <span style="font-size:0.7rem;color:var(--emerald);">${mealGapStr} • โปรตีน ${stats7.mealProtein}g</span>
          </div>
          <div class="adaptive-metric-box">
            <span>แผน 7 วันสัปดาห์นี้</span>
            <strong>${stats7.adherencePct}%</strong>
            <span style="font-size:0.7rem;">ฝึก ${stats7.workoutsDone}/${stats7.targetWorkouts} วัน • กิน ${stats7.doneMealSteps}/${stats7.totalMealSteps} มื้อ</span>
          </div>
          <div class="adaptive-metric-box">
            <span>คาดการณ์จากแผน & การกิน</span>
            <strong class="${stats7.estKgPerWeekFromPlan <= 0 ? "text-emerald" : "text-amber"}">${stats7.estKgPerWeekFromPlan > 0 ? "+" : ""}${stats7.estKgPerWeekFromPlan} กก./วิค</strong>
            <span style="font-size:0.7rem;">ถึงเป้าใน ~${estWeeksFromPlan} สัปดาห์${hasWeighIns ? ` (ชั่งจริง ${actualDelta > 0 ? "+" : ""}${actualDelta} กก.)` : ""}</span>
          </div>
        </div>
      </div>
      <div class="adaptive-action-box ${boxClass}">
        <strong>🔧 คำแนะนำการปรับแผนรอบถัดไป</strong>
        <p class="small" style="color:var(--ink-2);">${actionHeadline}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${suggestedAdj !== 0 ? `<button type="button" class="btn btn-primary btn-sm" id="applyCalibrationBtn" data-adj="${suggestedAdj}">🔧 ปรับแคลอรี่ ${suggestedAdj > 0 ? "+" : ""}${suggestedAdj} kcal อัตโนมัติ</button>` : ""}
          <button type="button" class="btn btn-outline btn-sm" id="coachJumpDailyBtn">📅 ไปติ๊กแผน 7 วัน</button>
          <button type="button" class="btn btn-outline btn-sm" id="coachJumpNutriBtn">🥗 ปรับเมนู 5 มื้อ</button>
          ${calAdj !== 0 ? `<button type="button" class="btn btn-outline btn-sm" id="resetCalibrationBtn">รีเซ็ตค่าปรับจูน (${calAdj > 0 ? "+" : ""}${calAdj})</button>` : ""}
        </div>
      </div>
    </div>
  `;

  const applyBtn = document.getElementById("applyCalibrationBtn");
  if (applyBtn) {
    applyBtn.addEventListener("click", () => {
      const adj = Number(applyBtn.dataset.adj) || 0;
      state.calorieCalibration = clamp((Number(state.calorieCalibration) || 0) + adj, -400, 400);
      renderAll();
      showToast(`ปรับจูนแคลอรี่ตามผลจริง ${adj > 0 ? "+" : ""}${adj} kcal/วัน เรียบร้อย!`);
    });
  }
  const resetCalBtn = document.getElementById("resetCalibrationBtn");
  if (resetCalBtn) {
    resetCalBtn.addEventListener("click", () => {
      state.calorieCalibration = 0;
      renderAll();
      showToast("รีเซ็ตค่าปรับจูนแคลอรี่กลับเป็นค่าตั้งต้นแล้ว");
    });
  }
  const jDaily = document.getElementById("coachJumpDailyBtn");
  if (jDaily) jDaily.addEventListener("click", () => switchTab("daily"));
  const jNutri = document.getElementById("coachJumpNutriBtn");
  if (jNutri) jNutri.addEventListener("click", () => switchTab("nutrition"));
}

function renderProjectionChart(startW, endW, totalWeeks) {
  const container = document.getElementById("projectionChart");
  const W = 620, H = 260;
  const padL = 56, padR = 34, padT = 30, padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const steps = 6;
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const eased = startW > endW ? Math.pow(t, 0.88) : t;
    const wk = Math.round(totalWeeks * t);
    const val = startW + (endW - startW) * eased;
    points.push({ wk, val });
  }

  // Actual check-in points mapped onto elapsed weeks
  const sortedLogs = [...(state.checkins || [])].sort((a, b) => a.date.localeCompare(b.date));
  const actualPoints = [];
  if (sortedLogs.length >= 1) {
    const t0 = new Date(sortedLogs[0].date).getTime();
    for (const log of sortedLogs) {
      const wk = clamp((new Date(log.date).getTime() - t0) / (1000 * 60 * 60 * 24 * 7), 0, totalWeeks);
      actualPoints.push({ wk, val: Number(log.weight), date: log.date });
    }
  }

  const allVals = [...points.map((p) => p.val), ...actualPoints.map((p) => p.val)];
  const minVal = Math.floor(Math.min(...allVals) - 1.5);
  const maxVal = Math.ceil(Math.max(...allVals) + 2.0);
  const range = Math.max(2, maxVal - minVal);

  const mapX = (wk) => padL + (wk / Math.max(1, totalWeeks)) * plotW;
  const mapY = (val) => padT + plotH - ((val - minVal) / range) * plotH;

  const pathD = points.map((p, i) => `${i === 0 ? "M" : "L"} ${mapX(p.wk).toFixed(1)} ${mapY(p.val).toFixed(1)}`).join(" ");
  const areaD = `${pathD} L ${mapX(totalWeeks).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${padL} ${(padT + plotH).toFixed(1)} Z`;

  const actualPathD = actualPoints.length >= 2
    ? actualPoints.map((p, i) => `${i === 0 ? "M" : "L"} ${mapX(p.wk).toFixed(1)} ${mapY(p.val).toFixed(1)}`).join(" ")
    : "";

  // Horizontal grid lines (4 lines)
  const yTicks = [];
  for (let i = 0; i <= 3; i++) {
    const v = minVal + (range * i) / 3;
    yTicks.push({ v, y: mapY(v) });
  }

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟเปรียบเทียบน้ำหนักคาดการณ์และน้ำหนักจริง">
      <defs>
        <linearGradient id="projGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#10B981" stop-opacity="0.28" />
          <stop offset="100%" stop-color="#10B981" stop-opacity="0.02" />
        </linearGradient>
      </defs>

      ${yTicks.map((t) => `
        <line x1="${padL}" y1="${t.y.toFixed(1)}" x2="${W - padR}" y2="${t.y.toFixed(1)}" stroke="#E2E8F0" stroke-dasharray="4 4" />
        <text x="${padL - 10}" y="${(t.y + 4).toFixed(1)}" text-anchor="end" fill="#64748B" font-size="11" font-family="Outfit, sans-serif">${t.v.toFixed(1)}</text>
      `).join("")}

      <path d="${areaD}" fill="url(#projGrad)" />
      <path d="${pathD}" fill="none" stroke="#059669" stroke-width="3" stroke-dasharray="${actualPoints.length >= 2 ? "6 4" : "none"}" stroke-linecap="round" stroke-linejoin="round" />

      ${points.map((p, idx) => {
        const cx = mapX(p.wk);
        const cy = mapY(p.val);
        const isFirst = idx === 0;
        const isEnd = idx === points.length - 1;
        const labelX = isFirst ? cx + 8 : (isEnd ? cx - 4 : cx);
        const anchor = isFirst ? "start" : (isEnd ? "end" : "middle");
        return `
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isEnd ? 5.5 : 3.8}" fill="${isEnd ? "#059669" : "#FFFFFF"}" stroke="#059669" stroke-width="2.2" />
          <text x="${labelX.toFixed(1)}" y="${(cy - 11).toFixed(1)}" text-anchor="${anchor}" fill="#0F172A" font-size="11" font-weight="700" font-family="Outfit, sans-serif">${p.val.toFixed(1)}</text>
          <text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="#64748B" font-size="11" font-family="Prompt, sans-serif">${p.wk === 0 ? "เริ่มต้น" : `สัปดาห์ ${p.wk}`}</text>
        `;
      }).join("")}

      ${actualPathD ? `<path d="${actualPathD}" fill="none" stroke="#EA580C" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" />` : ""}
      ${actualPoints.map((p, idx) => {
        const cx = mapX(p.wk);
        const cy = mapY(p.val);
        const isLatest = idx === actualPoints.length - 1;
        const pillX = clamp(cx + 10, padL + 46, W - padR - 64);
        const pillY = Math.max(4, cy - 22);
        return `
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isLatest ? 6 : 4.5}" fill="#EA580C" stroke="#FFFFFF" stroke-width="2" />
          ${isLatest ? `
            <rect x="${pillX.toFixed(1)}" y="${pillY.toFixed(1)}" width="62" height="17" rx="8.5" fill="#EA580C" />
            <text x="${(pillX + 31).toFixed(1)}" y="${(pillY + 12).toFixed(1)}" text-anchor="middle" fill="#FFFFFF" font-size="10" font-weight="700" font-family="Outfit, sans-serif">จริง ${p.val.toFixed(1)}</text>
          ` : ""}
        `;
      }).join("")}
    </svg>
  `;
}

function renderCheckinList() {
  const listEl = document.getElementById("checkinList");
  if (!state.checkins.length) {
    listEl.innerHTML = `<p class="muted small" style="padding:8px 0;">ยังไม่มีบันทึก — ลองบันทึกน้ำหนักเริ่มต้นของวันนี้เพื่อติดตามผลทุกสัปดาห์</p>`;
    return;
  }

  const sorted = [...state.checkins].sort((a, b) => b.date.localeCompare(a.date));
  listEl.innerHTML = sorted.map((c) => {
    const diff = Number((c.weight - state.weight).toFixed(1));
    const diffStr = diff === 0 ? "เท่าเริ่มต้น" : `${diff > 0 ? "+" : ""}${diff} กก.`;
    return `
      <div class="checkin-item">
        <div class="checkin-left">
          <span class="badge badge--dark num">${c.date}</span>
          <strong class="num">${Number(c.weight).toFixed(1)} กก.</strong>
          <span class="badge badge--emerald">${diffStr}</span>
          <span class="muted">${escapeHtml(c.note || "บันทึกประจำสัปดาห์")}</span>
        </div>
        <button type="button" class="checkin-delete" data-del-checkin="${c.id}" title="ลบรายการ">ลบ</button>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll("[data-del-checkin]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.delCheckin;
      state.checkins = state.checkins.filter((item) => item.id !== id);
      saveState();
      renderTimelineTab(calculatePlan());
      showToast("ลบรายการบันทึกแล้ว");
    });
  });
}

/* ================= REST TIMER & WEB AUDIO ================= */
function updateTimerDisplay() {
  const m = String(Math.floor(timerRemainSec / 60)).padStart(2, "0");
  const s = String(timerRemainSec % 60).padStart(2, "0");
  document.getElementById("timerDisplay").textContent = `${m}:${s}`;
}

function setTimerSeconds(sec) {
  stopTimer();
  timerTotalSec = sec;
  timerRemainSec = sec;
  updateTimerDisplay();
  document.getElementById("timerStateLabel").textContent = "พร้อมใช้งาน";
  document.querySelectorAll(".timer-presets .chip-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.timer) === sec);
  });
}

function startTimer() {
  if (timerInterval) {
    stopTimer();
    return;
  }
  if (timerRemainSec <= 0) timerRemainSec = timerTotalSec;
  document.getElementById("timerStartBtn").textContent = "หยุดชั่วคราว";
  document.getElementById("timerStateLabel").textContent = "กำลังนับถอยหลัง";
  timerInterval = setInterval(() => {
    timerRemainSec--;
    updateTimerDisplay();
    if (timerRemainSec <= 0) {
      stopTimer();
      document.getElementById("timerStateLabel").textContent = "ครบเวลาพัก! ลุยเซ็ตถัดไป";
      playBeep();
      showToast("⏰ ครบเวลาพักแล้ว! ลุยเซ็ตถัดไปได้เลย");
    }
  }, 1000);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  document.getElementById("timerStartBtn").textContent = "เริ่มจับเวลา";
}

function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.45);
  } catch {
    // audio optional
  }
}

/* ================= NAVIGATION & EVENTS ================= */
function switchTab(tabId) {
  state.activeTab = tabId;
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabId}`);
  });
  document.querySelectorAll(".nav-tab, .mobile-nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
  saveState();
}

function bindEvents() {
  // Navigation tabs
  document.querySelectorAll("[data-tab]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab(el.dataset.tab);
    });
  });

  document.querySelectorAll("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.jump));
  });

  document.getElementById("goToWorkoutBtn").addEventListener("click", () => switchTab("workout"));

  document.getElementById("resetDefaultBtn").addEventListener("click", () => {
    state = structuredClone(DEFAULT_STATE);
    renderAll();
    showToast("รีเซ็ตค่าเริ่มต้นเรียบร้อย");
  });

  // Gender toggle
  document.querySelectorAll("#genderToggle .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.gender = btn.dataset.gender;
      // adjust sensible defaults if still untouched
      if (state.gender === "female" && state.height === 172 && state.weight === 74) {
        state.height = 160;
        state.weight = 58;
        state.targetWeight = 52;
      } else if (state.gender === "male" && state.height === 160 && state.weight === 58) {
        state.height = 172;
        state.weight = 74;
        state.targetWeight = 67;
      }
      renderAll();
    });
  });

  // Goal choices
  document.querySelectorAll("#goalChoices .choice-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.goal = btn.dataset.goal;
      renderAll();
    });
  });

  // Lifestyle choices
  document.querySelectorAll("#lifestyleChoices .choice-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.lifestyle = btn.dataset.lifestyle;
      state.mealMode = state.lifestyle === "busy" ? "busy" : "prep";
      renderAll();
    });
  });

  // Location choices
  document.querySelectorAll("#locationChoices .choice-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.location = btn.dataset.location;
      renderAll();
    });
  });

  // Level choices
  document.querySelectorAll("#levelChoices .choice-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.level = btn.dataset.level;
      renderAll();
    });
  });

  // Numeric inputs
  ["inputAge", "inputHeight", "inputWeight", "inputTargetWeight"].forEach((id) => {
    const keyMap = {
      inputAge: "age",
      inputHeight: "height",
      inputWeight: "weight",
      inputTargetWeight: "targetWeight"
    };
    document.getElementById(id).addEventListener("input", (e) => {
      const val = parseFloat(e.target.value);
      if (!Number.isNaN(val) && val > 0) {
        state[keyMap[id]] = val;
        renderAll();
      }
    });
  });

  document.getElementById("inputActivity").addEventListener("change", (e) => {
    state.activity = parseFloat(e.target.value);
    renderAll();
  });

  // 7-Day Real Calendar Week Navigation
  const prevWk = document.getElementById("prevWeekBtn");
  const thisWk = document.getElementById("thisWeekBtn");
  const nextWk = document.getElementById("nextWeekBtn");
  if (prevWk) {
    prevWk.addEventListener("click", () => {
      state.dailyWeekOffset = (Number(state.dailyWeekOffset) || 0) - 1;
      state.selectedCalendarDate = null;
      renderDailyScheduleTab(calculatePlan());
      saveState();
    });
  }
  if (thisWk) {
    thisWk.addEventListener("click", () => {
      state.dailyWeekOffset = 0;
      state.selectedCalendarDate = toLocalIsoDate(new Date());
      renderDailyScheduleTab(calculatePlan());
      saveState();
    });
  }
  if (nextWk) {
    nextWk.addEventListener("click", () => {
      state.dailyWeekOffset = (Number(state.dailyWeekOffset) || 0) + 1;
      state.selectedCalendarDate = null;
      renderDailyScheduleTab(calculatePlan());
      saveState();
    });
  }

  // Workout quick switches
  document.querySelectorAll("#quickLocationSwitch .seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      state.location = b.dataset.val;
      renderAll();
      showToast(`สลับเป็นตาราง${state.location === "home" ? "ออกกำลังกายที่บ้าน" : "ออกกำลังกายที่ยิม"}`);
    });
  });
  document.querySelectorAll("#quickLevelSwitch .seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      state.level = b.dataset.val;
      renderAll();
      showToast(`สลับเป็น${state.level === "beginner" ? "ฉบับมือใหม่" : "ฉบับมืออาชีพ"}`);
    });
  });
  document.querySelectorAll("#quickLifestyleSwitch .seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      state.lifestyle = b.dataset.val;
      renderAll();
      showToast(`สลับเป็นตาราง${state.lifestyle === "busy" ? "คนทำงานเวลาน้อย" : "คนมีเวลาจัดเต็ม"}`);
    });
  });

  // Home equipment custom input & clear
  const clearEqBtn = document.getElementById("clearHomeEqBtn");
  if (clearEqBtn) {
    clearEqBtn.addEventListener("click", () => {
      state.homeEquipment = [];
      state.customEquipment = [];
      renderAll();
      showToast("เปลี่ยนเป็นโหมด Bodyweight ล้วน (ไม่ใช้อุปกรณ์) แล้ว");
    });
  }

  const customEqForm = document.getElementById("customEquipmentForm");
  if (customEqForm) {
    customEqForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = document.getElementById("customEquipmentInput");
      const raw = input.value.trim();
      if (!raw) return;

      const entries = raw.split(/[,،、\n]+/).map((s) => s.trim()).filter(Boolean);
      for (const name of entries) {
        let mapsTo = null;
        for (const rule of CUSTOM_EQ_KEYWORDS) {
          if (rule.match.test(name)) {
            mapsTo = rule.mapsTo;
            break;
          }
        }
        const alreadyExists = (state.customEquipment || []).some(
          (item) => item.name.toLowerCase() === name.toLowerCase()
        );
        if (!alreadyExists) {
          state.customEquipment = [...(state.customEquipment || []), { name, mapsTo }];
        }
      }

      input.value = "";
      renderAll();
      showToast(`เพิ่มอุปกรณ์ "${entries.join(", ")}" และอัปเดตตารางฝึกแล้ว!`);
    });
  }

  // Workout History logging events
  const quickLogTodayBtn = document.getElementById("quickLogTodayBtn");
  if (quickLogTodayBtn) {
    quickLogTodayBtn.addEventListener("click", () => {
      const noteEl = document.getElementById("workoutLogNote");
      recordWorkoutLog(getTodayIsoDate(), noteEl ? noteEl.value : "");
      if (noteEl) noteEl.value = "";
    });
  }

  const workoutLogForm = document.getElementById("workoutLogForm");
  if (workoutLogForm) {
    workoutLogForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const dateVal = document.getElementById("workoutLogDate").value || getTodayIsoDate();
      const noteVal = document.getElementById("workoutLogNote").value;
      recordWorkoutLog(dateVal, noteVal);
      document.getElementById("workoutLogNote").value = "";
    });
  }

  // Clear checks
  document.getElementById("clearChecksBtn").addEventListener("click", () => {
    const prefix = `${state.selectedDayIdx}_`;
    Object.keys(state.checkedExercises).forEach((k) => {
      if (k.startsWith(prefix)) delete state.checkedExercises[k];
    });
    renderWorkoutTab(calculatePlan());
    saveState();
    showToast("ล้างเช็คลิสต์ของวันนี้แล้ว");
  });

  // Timer controls
  document.querySelectorAll(".timer-presets .chip-btn").forEach((b) => {
    b.addEventListener("click", () => setTimerSeconds(Number(b.dataset.timer)));
  });
  document.getElementById("timerStartBtn").addEventListener("click", startTimer);
  document.getElementById("timerResetBtn").addEventListener("click", () => setTimerSeconds(timerTotalSec));

  // Nutrition controls
  document.querySelectorAll("#mealModeSwitch .seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      state.mealMode = b.dataset.mode;
      renderNutritionTab(calculatePlan());
      syncPlannerInputs();
      saveState();
    });
  });
  document.getElementById("shuffleMealsBtn").addEventListener("click", () => {
    const slots = ["breakfast", "lunch", "pre_workout", "post_workout", "dinner"];
    let changedCount = 0;
    slots.forEach((slot) => {
      if (state.pinnedMeals && state.pinnedMeals[slot]) return; // keep pinned daily-repeat meals!
      state.mealIndices[slot] = (state.mealIndices[slot] || 0) + 1;
      changedCount++;
    });
    const nowPlan = calculatePlan();
    renderNutritionTab(nowPlan);
    renderDailyScheduleTab(nowPlan);
    saveState();
    showToast(
      changedCount === 0
        ? "ทุกมื้อถูกล็อกกินซ้ำไว้อยู่ — ปลดล็อกมื้อที่อยากเปลี่ยนก่อนนะครับ"
        : `สุ่มชุดเมนูใหม่ ${changedCount} มื้อแล้ว (คงมื้อที่ล็อกกินซ้ำไว้ให้เดิม)`
    );
  });
  document.getElementById("resetWaterBtn").addEventListener("click", () => {
    state.waterCount = 0;
    renderNutritionTab(calculatePlan());
    saveState();
  });

  // Smart Canteen Advisor events
  const canteenInput = document.getElementById("canteenInput");
  const canteenSlot = document.getElementById("canteenMealSlot");
  const runCanteenAnalysis = () => {
    state.canteenInput = canteenInput.value;
    state.canteenSlot = canteenSlot.value;
    renderCanteenResults(calculatePlan());
    saveState();
  };

  document.getElementById("analyzeCanteenBtn").addEventListener("click", () => {
    runCanteenAnalysis();
    if (!canteenInput.value.trim()) {
      showToast("กรุณาพิมพ์รายการอาหารที่มีวันนี้ก่อนนะครับ");
    } else {
      showToast("วิเคราะห์และจัดอันดับเมนูโรงอาหารเรียบร้อย!");
    }
  });

  document.getElementById("clearCanteenBtn").addEventListener("click", () => {
    canteenInput.value = "";
    state.canteenInput = "";
    renderCanteenResults(calculatePlan());
    saveState();
  });

  canteenSlot.addEventListener("change", runCanteenAnalysis);
  canteenInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      runCanteenAnalysis();
    }
  });

  document.querySelectorAll("#canteenStyleSwitch .seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      state.canteenStyle = b.dataset.style;
      syncPlannerInputs();
      renderCanteenResults(calculatePlan());
      saveState();
      showToast(
        state.canteenStyle === "tray"
          ? "สลับเป็นโหมดกับข้าวถาด (แนะนำวิธีตัก & จับคู่ 2 อย่าง)"
          : "สลับเป็นโหมดร้านตามสั่ง (แนะนำทริคสั่งแม่ค้าปรับสูตร)"
      );
    });
  });

  document.querySelectorAll(".canteen-presets [data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const presetKey = btn.dataset.preset;
      const text = CANTEEN_PRESETS[presetKey] || "";
      canteenInput.value = text;
      state.canteenInput = text;
      if (presetKey === "tray") {
        state.canteenStyle = "tray";
        state.canteenSlot = "lunch";
      } else if (presetKey === "cafe") {
        state.canteenStyle = "ordered";
        state.canteenSlot = "pre_workout";
      } else {
        state.canteenStyle = "ordered";
        state.canteenSlot = "lunch";
      }
      canteenSlot.value = state.canteenSlot;
      syncPlannerInputs();
      renderCanteenResults(calculatePlan());
      saveState();
      showToast("โหลดเมนูตัวอย่างและวิเคราะห์ให้แล้ว!");
    });
  });

  // Check-in form
  const dateInput = document.getElementById("logDate");
  if (dateInput && !dateInput.value) {
    dateInput.value = new Date().toISOString().slice(0, 10);
  }
  document.getElementById("checkinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const date = document.getElementById("logDate").value;
    const weight = parseFloat(document.getElementById("logWeight").value);
    const note = document.getElementById("logNote").value.trim();
    if (!date || Number.isNaN(weight)) return;

    state.checkins.push({
      id: String(Date.now()),
      date,
      weight,
      note
    });
    document.getElementById("logWeight").value = "";
    document.getElementById("logNote").value = "";
    saveState();
    renderTimelineTab(calculatePlan());
    showToast(`บันทึกน้ำหนัก ${weight.toFixed(1)} กก. และอัปเดตกราฟผลจริงแล้ว!`);
  });

  // Demo 4-week check-ins button so user can immediately see how Adaptive Reality Check works
  const demoBtn = document.getElementById("demoCheckinBtn");
  if (demoBtn) {
    demoBtn.addEventListener("click", () => {
      const baseW = Number(state.weight) || 74;
      const now = new Date();
      const fmt = (daysAgo) => {
        const d = new Date(now.getTime() - daysAgo * 86400000);
        return d.toISOString().slice(0, 10);
      };
      // Simulate 4 weeks where weight slows down slightly in weeks 3-4 so user sees adaptive coach trigger!
      state.checkins = [
        { id: "demo1", date: fmt(28), weight: Number(baseW.toFixed(1)), note: "เริ่มต้นสัปดาห์ที่ 1" },
        { id: "demo2", date: fmt(21), weight: Number((baseW - 0.5).toFixed(1)), note: "สัปดาห์ 2 ลดตามแผน ตัวเบาขึ้น" },
        { id: "demo3", date: fmt(14), weight: Number((baseW - 0.6).toFixed(1)), note: "สัปดาห์ 3 มีกินเลี้ยง 1 มื้อ" },
        { id: "demo4", date: fmt(7), weight: Number((baseW - 0.5).toFixed(1)), note: "สัปดาห์ 4 น้ำหนักเริ่มนิ่ง" }
      ];
      saveState();
      renderTimelineTab(calculatePlan());
      showToast("จำลองข้อมูล 4 สัปดาห์แล้ว — ดูผลวิเคราะห์ & ปุ่มปรับแคลอรี่อัตโนมัติได้เลย!");
    });
  }

  // Modal close
  document.getElementById("modalCloseBtn").addEventListener("click", closeExerciseModal);
  document.getElementById("exerciseModal").addEventListener("click", (e) => {
    if (e.target.id === "exerciseModal") closeExerciseModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeExerciseModal();
  });
}

/* ================= UTILITIES ================= */
function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function formatNum(n) {
  return Number(n).toLocaleString("th-TH");
}

function setValIfNotFocused(id, val) {
  const el = document.getElementById(id);
  if (el && document.activeElement !== el) {
    el.value = val;
  }
}

function escapeHtml(str) {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2300);
}

/* ================= PWA INSTALL & SERVICE WORKER ================= */
let deferredInstallPrompt = null;

function initPWA() {
  // Register Service Worker (works on HTTPS like Vercel & localhost)
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // ignore on file:// protocol
    });
  }

  const installBtn = document.getElementById("installAppBtn");
  if (!installBtn) return;

  // Hide install button if already running as installed standalone mobile app
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (isStandalone) {
    installBtn.classList.add("hidden");
    return;
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    installBtn.classList.add("hidden");
    showToast("🎉 ติดตั้ง FitCraft TH ลงบนหน้าจอมือถือสำเร็จแล้ว!");
  });

  installBtn.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === "accepted") {
        deferredInstallPrompt = null;
      }
      return;
    }

    // Fallback guide modal for iOS Safari / desktop browsers
    document.getElementById("modalBody").innerHTML = `
      <span class="step-badge">📱 INSTALL AS MOBILE APP (PWA)</span>
      <h2 id="modalTitle" style="margin-bottom:6px;">ติดตั้ง FitCraft TH ไว้บนหน้าจอมือถือ</h2>
      <p class="muted" style="margin-bottom:14px;">เปิดใช้งานเต็มหน้าจอได้เหมือนแอพจริง ไม่ต้องโหลดจาก App Store / Play Store</p>

      <div class="modal-box modal-box--tip">
        <strong>🍎 สำหรับ iPhone / iPad (เปิดด้วย Safari):</strong>
        <ol class="modal-steps" style="margin:6px 0 0;">
          <li>เปิดลิงก์เว็บนี้ผ่านเบราว์เซอร์ <strong>Safari</strong></li>
          <li>แตะปุ่ม <strong>แชร์ (สี่เหลี่ยมมีลูกศรชี้ขึ้น ⬆️)</strong> ด้านล่างจอ</li>
          <li>เลื่อนลงแล้วเลือก <strong>"เพิ่มไปยังหน้าจอโฮม" (Add to Home Screen)</strong></li>
          <li>กด <strong>"เพิ่ม" (Add)</strong> — ไอคอน FitCraft TH จะขึ้นบนหน้าจอทันที</li>
        </ol>
      </div>

      <div class="modal-box" style="background:var(--blue-soft);border:1px solid #bfdbfe;color:#1e3a8a;margin-top:10px;">
        <strong>🤖 สำหรับ Android (เปิดด้วย Chrome):</strong>
        <ol class="modal-steps" style="margin:6px 0 0;color:#1e3a8a;">
          <li>เปิดลิงก์เว็บนี้ผ่าน <strong>Google Chrome</strong></li>
          <li>แตะเมนู <strong>จุด 3 จุด (⋮)</strong> มุมขวาบน</li>
          <li>เลือก <strong>"ติดตั้งแอพ" (Install app)</strong> หรือ <strong>"เพิ่มลงหน้าจอหลัก"</strong></li>
        </ol>
      </div>
    `;
    const modal = document.getElementById("exerciseModal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  });
}

/* ================= INIT ================= */
document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  initPWA();
  updateTimerDisplay();
  renderAll();
  switchTab(state.activeTab || "planner");
  // Keep live clock updated every 30s
  setInterval(updateLiveClockBanner, 30000);
});
