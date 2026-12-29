import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  Bot,
  CheckCircle2,
  Clock,
  FileAudio,
  FileText,
  History,
  Image as ImageIcon,
  Layers,
  Lock,
  Mail,
  Menu,
  Mic,
  MicOff,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  User,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "../api";

const SPEECH_LANGS = [
  { code: "mr-IN", label: "मराठी" },
  { code: "hi-IN", label: "हिंदी" },
  { code: "en-IN", label: "English" },
];

const PENDING_QUEUE_STORAGE_KEY = "saahayak_pending_submissions";

function makeIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `idem-${crypto.randomUUID()}`;
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function loadPendingQueue() {
  try {
    const raw = localStorage.getItem(PENDING_QUEUE_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistPendingQueue(items) {
  try {
    localStorage.setItem(PENDING_QUEUE_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

function DynamicFieldInput({ field, value, onChange, missingNote }) {
  const ftype = (field.field_type || field.type || "text").toLowerCase();
  const strVal =
    value === undefined || value === null
      ? ""
      : typeof value === "boolean"
        ? value
          ? "true"
          : "false"
        : String(value);
  const labelText = field.prompt || field.label || field.field_id;
  const enumOptions =
    Array.isArray(field.options) && field.options.length > 0
      ? field.options
      : String(field.constraint || "")
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);

  const handleTypedChange = (raw) => {
    if (raw === "") {
      onChange(undefined);
      return;
    }
    if (ftype === "boolean") {
      onChange(raw === "true");
      return;
    }
    if (ftype === "integer") {
      const parsed = Number.parseInt(raw, 10);
      onChange(Number.isNaN(parsed) ? raw : parsed);
      return;
    }
    onChange(raw);
  };

  return (
    <div className="space-y-1">
      <label className="block text-xs font-medium text-slate-700">
        {labelText}
        {field.required && <span className="text-rose-600 ml-0.5">*</span>}
        <span className="ml-1.5 font-mono text-[10px] text-slate-400">
          ({field.field_id})
        </span>
      </label>
      {ftype === "boolean" ? (
        <select
          value={strVal}
          onChange={(e) => handleTypedChange(e.target.value)}
          className={`w-full border rounded-lg px-3 py-2 text-xs bg-white ${missingNote ? "border-amber-400 bg-amber-50/40" : "border-slate-300"
            }`}
        >
          <option value="">Select Yes / No...</option>
          <option value="true">Yes (True)</option>
          <option value="false">No (False)</option>
        </select>
      ) : ftype === "enum" && enumOptions.length > 0 ? (
        <select
          value={strVal}
          onChange={(e) => handleTypedChange(e.target.value)}
          className={`w-full border rounded-lg px-3 py-2 text-xs bg-white ${missingNote ? "border-amber-400 bg-amber-50/40" : "border-slate-300"
            }`}
        >
          <option value="">Select an option...</option>
          {enumOptions.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={ftype === "integer" ? "number" : "text"}
          value={strVal}
          onChange={(e) => handleTypedChange(e.target.value)}
          placeholder={
            field.help_text ||
            (field.constraint ? `Range/format: ${field.constraint}` : `Enter ${labelText}...`)
          }
          className={`w-full border rounded-lg px-3 py-2 text-xs bg-white ${missingNote ? "border-amber-400 bg-amber-50/40" : "border-slate-300"
            }`}
        />
      )}
      {missingNote && (
        <div className="text-[11px] text-amber-800">{missingNote}</div>
      )}
    </div>
  );
}

function getConfirmationLocale(langCode) {
  const raw = String(langCode || "en").toLowerCase();
  const key = raw.startsWith("mr")
    ? "mr"
    : raw.startsWith("hi") || raw === "hinglish"
      ? "hi"
      : "en";

  if (key === "mr") {
    return {
      key: "mr",
      badge: "Citizen Pre-Submission Confirmation / तक्रार सबमिट करण्यापूर्वी पुष्टी",
      title: "Review & Edit Details Before Creating Ticket / तक्रार नोंदवण्यापूर्वी तपशील तपासा",
      subtitle:
        "Edit any field below or speak in chat to update automatically. / खालील माहिती बदला किंवा चॅटमध्ये बोलून अद्ययावत करा.",
      langTag: "Lang / भाषा",
      confTag: "Confidence / विश्वासार्हता",
      sensitiveTitle:
        "Sensitive / Identity-Protected Category Detected / संवेदनशील व ओळख-गोपनीय तक्रार:",
      sensitiveBody:
        "Your name and contact will be masked in the officer queue, and auto-closure is blocked. / तुमचे नाव व संपर्क अधिकारी यादीत गुप्त ठेवले जातील आणि तक्रार आपोआप बंद होणार नाही.",
      missingTitle:
        "Details Still Missing (Speak via Mic or Enter Below) / राहिलेला तपशील (माइकने बोला किंवा खाली भरा):",
      missingTaluka:
        "Which taluka in Nanded district is affected? / नांदेड जिल्ह्यातील कोणता तालुका प्रभावित आहे?",
      missingLocation:
        "Please add nearest locality or landmark. / कृपया जवळचा परिसर किंवा खूण (Landmark) भरा.",
      missingCategory:
        "Clarify or select the specific civic category. / कृपया नेमका तक्रार प्रकार निवडा.",
      citizenName: "Citizen Name / नागरिकाचे नाव",
      phone: "Phone Number (SMS updates) / मोबाईल नंबर (SMS अपडेटसाठी)",
      email: "Email Address (Confirmation) / ईमेल पत्ता (ईमेल पुष्टीसाठी)",
      category: "Category / तक्रार प्रकार",
      urgency: "Urgency / तातडी",
      taluka: "Taluka / तालुका",
      selectTaluka: "Select Taluka... / तालुका निवडा...",
      locality: "Locality / Landmark (English) / परिसर / खूण (इंग्रजी)",
      localityLocal: "Locality in Marathi / मराठी परिसर / खूण",
      localityPlaceholder: "e.g., Vazirabad, Near Bus Stand",
      summary: "Normalized Summary (English) / तक्रारीचा सारांश (इंग्रजी)",
      summaryLocal: "Summary in Marathi / मराठी सारांश",
      urgencyLabels: {
        CRITICAL: "CRITICAL / अतितातडीचे",
        HIGH: "HIGH / उच्च",
        MEDIUM: "MEDIUM / मध्यम",
        LOW: "LOW / सामान्य",
      },
      photoTitle: "Real Photo Verification / छायाचित्र पडताळणी (फोटो)",
      photoVerified: "ADVISORY MATCH / जुळणारा फोटो",
      photoRecommended: "RECOMMENDED / शिफारस",
      photoOptional: "OPTIONAL / ऐच्छिक",
      reverify: "Re-verify / पुन्हा तपासा",
      uploadPhoto: "Upload Real Photo / खरा फोटो अपलोड करा",
      replacePhoto: "Replace Photo / फोटो बदला",
      photoHintPrefix: "Recommended visual evidence / शिफारस केलेला पुरावा:",
      photoAdvisoryNote:
        "Photo check is advisory only — complaints are never rejected and unverified photos go to Human Review. / फोटो तपासणी केवळ मार्गदर्शनासाठी आहे — तक्रार कधीही नाकारली जात नाही.",
      photoChecking: "Checking photo authenticity and issue match... / फोटो तपासला जात आहे...",
      photoMatchLabel: "AI Recommendation: Photo Matches / AI मत: फोटो समस्येशी जुळतो",
      photoMismatchLabel:
        "AI Recommendation: Uncertain / Mismatch (Human Review) / AI मत: अनिश्चित (मानवी पुनरावलोकन)",
      cancel: "Cancel / रद्द करा",
      submit: "Confirm & Submit Grievance / तक्रार निश्चित करून सबमिट करा",
      submitting: "Running Agent Pipeline... / तक्रार पाठवली जात आहे...",
    };
  }

  if (key === "hi") {
    return {
      key: "hi",
      badge: "Citizen Pre-Submission Confirmation / शिकायत दर्ज करने से पहले पुष्टि",
      title: "Review & Edit Details Before Creating Ticket / टिकट बनाने से पहले विवरण जांचें",
      subtitle:
        "Edit any field below or speak in chat to update automatically. / नीचे कोई भी विवरण बदलें या चैट में बोलकर जोड़ें।",
      langTag: "Lang / भाषा",
      confTag: "Confidence / सटीकता",
      sensitiveTitle:
        "Sensitive / Identity-Protected Category Detected / संवेदनशील व गोपनीय श्रेणी:",
      sensitiveBody:
        "Your name and contact will be masked in the officer queue, and auto-closure is blocked. / आपका नाम और संपर्क अधिकारी सूची में गोपनीय रखा जाएगा और शिकायत स्वतः बंद नहीं होगी।",
      missingTitle:
        "Details Still Missing (Speak via Mic or Enter Below) / शेष विवरण (माइक से बोलें या नीचे भरें):",
      missingTaluka:
        "Which taluka in Nanded district is affected? / नांदेड़ जिले का कौन सा तालुका प्रभावित है?",
      missingLocation:
        "Please add nearest locality or landmark. / कृपया नजदीकी क्षेत्र या लैंडमार्क दर्ज करें।",
      missingCategory:
        "Clarify or select the specific civic category. / कृपया सही शिकायत श्रेणी चुनें।",
      citizenName: "Citizen Name / नागरिक का नाम",
      phone: "Phone Number (SMS updates) / मोबाइल नंबर (SMS अपडेट के लिए)",
      email: "Email Address (Confirmation) / ईमेल पता (ईमेल पुष्टि के लिए)",
      category: "Category / शिकायत श्रेणी",
      urgency: "Urgency / तात्कालिकता",
      taluka: "Taluka / तालुका",
      selectTaluka: "Select Taluka... / तालुका चुनें...",
      locality: "Locality / Landmark (English) / क्षेत्र / स्थान (अंग्रेजी)",
      localityLocal: "Locality in Hindi / हिंदी क्षेत्र / स्थान",
      localityPlaceholder: "e.g., Vazirabad, Near Bus Stand",
      summary: "Normalized Summary (English) / शिकायत का सारांश (अंग्रेजी)",
      summaryLocal: "Summary in Hindi / हिंदी सारांश",
      urgencyLabels: {
        CRITICAL: "CRITICAL / अति-गंभीर",
        HIGH: "HIGH / उच्च",
        MEDIUM: "MEDIUM / मध्यम",
        LOW: "LOW / सामान्य",
      },
      photoTitle: "Real Photo Verification / फोटो सत्यापन",
      photoVerified: "ADVISORY MATCH / फोटो मेल खाता है",
      photoRecommended: "RECOMMENDED / अनुशंसित",
      photoOptional: "OPTIONAL / वैकल्पिक",
      reverify: "Re-verify / पुनः जांचें",
      uploadPhoto: "Upload Real Photo / असली फोटो अपलोड करें",
      replacePhoto: "Replace Photo / फोटो बदलें",
      photoHintPrefix: "Recommended visual evidence / अनुशंसित फोटो प्रमाण:",
      photoAdvisoryNote:
        "Photo check is advisory only — complaints are never rejected and unverified photos go to Human Review. / फोटो जांच केवल सुझाव के लिए है — शिकायत कभी अस्वीकार नहीं होती।",
      photoChecking: "Checking photo authenticity and issue match... / फोटो की जांच हो रही है...",
      photoMatchLabel: "AI Recommendation: Photo Matches / AI सुझाव: फोटो मेल खाता है",
      photoMismatchLabel:
        "AI Recommendation: Uncertain / Mismatch (Human Review) / AI सुझाव: अनिश्चित (अधिकारी समीक्षा)",
      cancel: "Cancel / रद्द करें",
      submit: "Confirm & Submit Grievance / शिकायत पुष्टि कर सबमिट करें",
      submitting: "Running Agent Pipeline... / शिकायत भेजी जा रही है...",
    };
  }

  return {
    key: "en",
    badge: "Citizen Pre-Submission Confirmation",
    title: "Review & Edit Details Before Creating Ticket",
    subtitle:
      "Edit any field below yourself, or speak / type missing details in chat and I will add them here automatically.",
    langTag: "Lang",
    confTag: "Confidence",
    sensitiveTitle: "Sensitive / Identity-Protected Category Detected:",
    sensitiveBody:
      "Your name and contact will be masked in the officer queue, and auto-closure is blocked by the Policy Gate.",
    missingTitle: "Details Still Missing (Speak via Mic or Enter Manually Below):",
    missingTaluka:
      "Which taluka in Nanded district is affected (select below or speak it in chat)?",
    missingLocation:
      "Please add the nearest locality, ward, or landmark (type below or speak it in chat).",
    missingCategory: "Clarify the specific civic issue or select the right category below.",
    citizenName: "Citizen Name",
    phone: "Phone Number (for SMS updates)",
    email: "Email Address (for Email confirmation)",
    category: "Category",
    urgency: "Urgency",
    taluka: "Taluka",
    selectTaluka: "Select Taluka...",
    locality: "Locality / Landmark",
    localityLocal: "",
    localityPlaceholder: "e.g., Vazirabad, Lahan, Ardhapur Town",
    summary: "Normalized Summary",
    summaryLocal: "",
    urgencyLabels: {
      CRITICAL: "CRITICAL",
      HIGH: "HIGH",
      MEDIUM: "MEDIUM",
      LOW: "LOW",
    },
    photoTitle: "Real Photo Verification",
    photoVerified: "ADVISORY MATCH",
    photoRecommended: "RECOMMENDED",
    photoOptional: "OPTIONAL",
    reverify: "Re-verify",
    uploadPhoto: "Upload Real Photo",
    replacePhoto: "Replace Photo",
    photoHintPrefix: "Recommended visual evidence:",
    photoAdvisoryNote:
      "Photo verification is advisory only — complaints are never rejected if no photo is uploaded or if AI flags uncertainty (routed to Human Review).",
    photoChecking: "Checking photo authenticity and issue match...",
    photoMatchLabel: "AI Recommendation: Photo Matches",
    photoMismatchLabel:
      "AI Recommendation: Uncertain / Mismatch (Routed to Human Review)",
    cancel: "Cancel",
    submit: "Confirm & Submit Grievance",
    submitting: "Running Agent Pipeline...",
  };
}

export default function CitizenPortal({
  user,
  metadata,
  grievances,
  onDataChanged,
}) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [ticketSearch, setTicketSearch] = useState("");

  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState("");
  const [speechLang, setSpeechLang] = useState("mr-IN");
  const [listening, setListening] = useState(false);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(true);
  const [speakingIdx, setSpeakingIdx] = useState(null);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Attachments & media refs
  const [attachedFiles, setAttachedFiles] = useState([]); // [{ name, type, size, base64? }]
  const fileInputRef = useRef(null);
  const recognitionRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const audioStreamRef = useRef(null);
  const audioPlayerRef = useRef(null);
  const chatEndRef = useRef(null);

  // Editable Pre-Submission Confirmation Draft
  const [draft, setDraft] = useState(null);
  const [draftAnswers, setDraftAnswers] = useState({});
  const [activeDraftId, setActiveDraftId] = useState(null);
  const [savedDrafts, setSavedDrafts] = useState([]);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftNotice, setDraftNotice] = useState("");
  const [citizenName, setCitizenName] = useState(user?.name || "");
  const [citizenContact, setCitizenContact] = useState(user?.contact || "");
  const [citizenEmail, setCitizenEmail] = useState(user?.email || "");
  const [rawInputForConfirm, setRawInputForConfirm] = useState("");
  const [draftAttachments, setDraftAttachments] = useState([]);
  const [draftImage, setDraftImage] = useState(null); // { name, type, size, base64, dataUrl, verification, verifying }
  const [lastSubmittedResult, setLastSubmittedResult] = useState(null);
  const [sessionTicketIds, setSessionTicketIds] = useState([]);
  const draftImageInputRef = useRef(null);

  // Offline resilience & idempotency queue (Extension 05)
  const [offlineSimulated, setOfflineSimulated] = useState(false);
  const [pendingQueue, setPendingQueue] = useState(() => loadPendingQueue());
  const [retryingQueue, setRetryingQueue] = useState(false);
  const [offlineNotice, setOfflineNotice] = useState("");

  // Dispute UI state
  const [disputeTicketId, setDisputeTicketId] = useState(null);
  const [disputeReason, setDisputeReason] = useState("");
  const [disputing, setDisputing] = useState(false);
  const [confirmingResolution, setConfirmingResolution] = useState(false);

  const loadSavedDrafts = useCallback(async () => {
    try {
      const res = await api.listDrafts(user?.email || "");
      setSavedDrafts(res?.drafts || []);
    } catch {
      // Ignore offline draft fetch errors
    }
  }, [user?.email]);

  useEffect(() => {
    if (user?.name) setCitizenName(user.name);
    if (user?.contact) setCitizenContact(user.contact);
    if (user?.email) setCitizenEmail(user.email);
  }, [user]);

  useEffect(() => {
    loadSavedDrafts();
  }, [loadSavedDrafts]);

  useEffect(() => {
    if (!selectedTicket?.ticket_id) return;
    const fresh = grievances.find((g) => g.ticket_id === selectedTicket.ticket_id);
    if (fresh) setSelectedTicket(fresh);
  }, [grievances, selectedTicket?.ticket_id]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, draft, lastSubmittedResult, loadingDraft]);

  const filteredTrackerTickets = useMemo(() => {
    const ownOnly = grievances.filter(
      (t) => t.is_owner || sessionTicketIds.includes(t.ticket_id)
    );
    const q = ticketSearch.trim().toLowerCase();
    if (!q) return ownOnly;
    return ownOnly.filter(
      (t) =>
        (t.ticket_id || "").toLowerCase().includes(q) ||
        (t.incident_id || "").toLowerCase().includes(q) ||
        (t.taluka || "").toLowerCase().includes(q)
    );
  }, [grievances, ticketSearch, sessionTicketIds]);

  const startNewChat = () => {
    setSelectedTicket(null);
    setMessages([]);
    setDraft(null);
    setDraftAnswers({});
    setActiveDraftId(null);
    setDraftNotice("");
    setOfflineNotice("");
    setLastSubmittedResult(null);
    setAttachedFiles([]);
    setDraftAttachments([]);
    setDraftImage(null);
    setError("");
  };

  const handleFileChange = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    const processed = await Promise.all(
      files.map(
        (file) =>
          new Promise((resolve) => {
            const baseMeta = {
              name: file.name,
              type: file.type || "application/octet-stream",
              size: file.size,
            };
            const isMedia =
              file.type.startsWith("audio/") || file.type.startsWith("image/");
            if (isMedia && file.size <= 5 * 1024 * 1024) {
              const reader = new FileReader();
              reader.onload = () => {
                const resStr = String(reader.result || "");
                const b64 = resStr.includes(",") ? resStr.split(",")[1] : resStr;
                resolve({
                  ...baseMeta,
                  base64: b64,
                  dataUrl: file.type.startsWith("image/") ? resStr : undefined,
                });
              };
              reader.onerror = () => resolve(baseMeta);
              reader.readAsDataURL(file);
            } else {
              resolve(baseMeta);
            }
          })
      )
    );

    setAttachedFiles((prev) => [...prev, ...processed]);
    e.target.value = "";
  };

  const removeAttachment = (idx) => {
    setAttachedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const stopAudioPlayback = () => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingIdx(null);
  };

  useEffect(() => {
    return () => {
      stopAudioPlayback();
      if (audioStreamRef.current) {
        audioStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const speakWithBrowserFallback = (text, language = "en", msgIdx = null) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window) || !text) {
      setSpeakingIdx(null);
      return;
    }
    const utter = new SpeechSynthesisUtterance(text);
    const targetBcp =
      language === "mr"
        ? "mr-IN"
        : language === "hi" || language === "hinglish"
          ? "hi-IN"
          : "en-IN";
    utter.lang = targetBcp;
    const voices = window.speechSynthesis.getVoices() || [];
    const matched =
      voices.find((v) => v.lang.toLowerCase() === targetBcp.toLowerCase()) ||
      voices.find((v) =>
        v.lang.toLowerCase().startsWith(targetBcp.slice(0, 2))
      ) ||
      (language === "mr"
        ? voices.find((v) => v.lang.toLowerCase().startsWith("hi"))
        : null);
    if (matched) utter.voice = matched;
    utter.onend = () => setSpeakingIdx(null);
    utter.onerror = () => setSpeakingIdx(null);
    if (msgIdx !== null) setSpeakingIdx(msgIdx);
    window.speechSynthesis.speak(utter);
  };

  const speakAssistantText = async (
    text,
    language = "en",
    cachedAudioBase64 = null,
    cachedMimeType = "audio/mpeg",
    msgIdx = null
  ) => {
    if (!text) return;
    stopAudioPlayback();
    setSpeakingIdx(msgIdx !== null ? msgIdx : -1);

    let b64 = cachedAudioBase64;
    let mime = cachedMimeType || "audio/mpeg";
    if (!b64) {
      try {
        const ttsRes = await api.synthesizeSpeech({ text, language });
        b64 = ttsRes?.audio_base64 || null;
        mime = ttsRes?.mime_type || "audio/mpeg";
      } catch {
        b64 = null;
      }
    }

    if (b64) {
      try {
        const player = new Audio(`data:${mime};base64,${b64}`);
        audioPlayerRef.current = player;
        player.onended = () => setSpeakingIdx(null);
        player.onerror = () => speakWithBrowserFallback(text, language, msgIdx);
        await player.play();
        return;
      } catch {
        // Fall back to browser speechSynthesis if autoplay/decode fails
      }
    }
    speakWithBrowserFallback(text, language, msgIdx);
  };

  const handleToggleSpeech = async () => {
    setError("");

    // Stop active MediaRecorder recording
    if (listening && mediaRecorderRef.current) {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        setListening(false);
      }
      return;
    }

    // Stop active SpeechRecognition fallback
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    // Prefer standard browser default mic (MediaRecorder) across all browsers
    if (
      typeof navigator !== "undefined" &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== "undefined"
    ) {
      try {
        stopAudioPlayback();
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        audioStreamRef.current = stream;

        const candidateMimes = [
          "audio/webm;codecs=opus",
          "audio/webm",
          "audio/mp4",
          "audio/ogg;codecs=opus",
        ];
        const mimeType =
          candidateMimes.find((m) => MediaRecorder.isTypeSupported(m)) || "";
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);

        audioChunksRef.current = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            audioChunksRef.current.push(ev.data);
          }
        };
        recorder.onstop = () => {
          setListening(false);
          stream.getTracks().forEach((t) => t.stop());
          audioStreamRef.current = null;
          mediaRecorderRef.current = null;

          const actualMime = recorder.mimeType || mimeType || "audio/webm";
          const blob = new Blob(audioChunksRef.current, { type: actualMime });
          if (blob.size < 256) return;

          const reader = new FileReader();
          reader.onload = async () => {
            const resStr = String(reader.result || "");
            const b64 = resStr.includes(",") ? resStr.split(",")[1] : resStr;
            const cleanMime = actualMime.split(";")[0];
            const voiceFile = {
              name: "voice-recording.webm",
              type: cleanMime,
              size: blob.size,
              base64: b64,
            };
            await runDraftExtraction("🎤 Voice message", [voiceFile], true);
          };
          reader.readAsDataURL(blob);
        };

        mediaRecorderRef.current = recorder;
        recorder.start();
        setListening(true);
        return;
      } catch (err) {
        if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
          setError("Microphone permission denied. Please allow browser mic access and try again.");
          return;
        }
        // Otherwise fall back to SpeechRecognition if available
      }
    }

    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setError(
        "Browser microphone recording is unavailable here. Please attach an audio file or type your message."
      );
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = speechLang;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => setListening(true);
    recognition.onend = () => setListening(false);
    recognition.onerror = (ev) => {
      setListening(false);
      setError(`Voice capture error: ${ev.error || "unknown"}`);
    };
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || "";
      if (transcript) {
        setInputText((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  const runDraftExtraction = async (
    textToAnalyze,
    filesForTurn = [],
    forceVoiceReply = false
  ) => {
    const cleanText = (textToAnalyze || "").trim();
    const effectiveText =
      cleanText ||
      (filesForTurn.length > 0
        ? `Attached grievance evidence files: ${filesForTurn
          .map((f) => f.name)
          .join(", ")}`
        : "");
    if (!effectiveText) return;

    setSelectedTicket(null);
    setError("");
    setLastSubmittedResult(null);
    setLoadingDraft(true);

    const attachmentMeta = filesForTurn.map(({ name, type, size }) => ({
      name,
      type,
      size,
    }));
    const audioAttachment = filesForTurn.find(
      (f) => f.type?.startsWith("audio/") && f.base64
    );
    const imageAttachment = filesForTurn.find(
      (f) => f.type?.startsWith("image/") && f.base64
    );

    const historyForTurn = messages.slice(-6).map((m) => ({
      role: m.role,
      text: m.text,
    }));

    const userMsgIdx = messages.length;
    setMessages((prev) => [
      ...prev,
      {
        role: "user",
        text: effectiveText,
        attachments: attachmentMeta,
      },
    ]);

    const wantVoice = Boolean(
      forceVoiceReply || voiceReplyEnabled || audioAttachment
    );

    const currentDraftPayload = draft
      ? {
        category_id: draft.category_id,
        description: draft.description,
        location: draft.location || "",
        taluka: draft.taluka || "",
        urgency: draft.urgency,
        language: draft.language,
        citizen_name: citizenName,
        citizen_contact: citizenContact,
        confidence: draft.confidence,
      }
      : null;

    try {
      const res = await api.intakeDraft({
        raw_input: cleanText === "🎤 Voice message" ? "" : effectiveText,
        citizen_name: citizenName,
        citizen_contact: citizenContact,
        audio_base64: audioAttachment?.base64 || null,
        audio_mime_type: audioAttachment?.type || null,
        image_base64: imageAttachment?.base64 || null,
        image_mime_type: imageAttachment?.type || null,
        voice_reply: wantVoice,
        attachments: attachmentMeta,
        conversation_history: historyForTurn,
        current_draft: currentDraftPayload,
      });
      const extracted = res.draft;
      const isComplaint =
        res.requires_citizen_confirmation !== false &&
        extracted?.is_complaint !== false;

      if (audioAttachment && extracted?.spoken_transcript) {
        setMessages((prev) =>
          prev.map((m, idx) =>
            idx === userMsgIdx
              ? { ...m, text: `🎤 "${extracted.spoken_transcript}"` }
              : m
          )
        );
      }

      if (!isComplaint) {
        const replyText =
          extracted?.assistant_reply ||
          "Hello! Please describe your civic grievance along with your locality and taluka so I can prepare a ticket draft.";
        if (!currentDraftPayload) {
          setDraft(null);
          setDraftImage(null);
        }
        const replyIdx = userMsgIdx + 1;
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            text: replyText,
            language: extracted?.language || "en",
            audioBase64: res.reply_audio_base64 || null,
            audioMimeType: res.reply_audio_mime_type || "audio/mpeg",
          },
        ]);
        if (wantVoice) {
          speakAssistantText(
            replyText,
            extracted?.language || "en",
            res.reply_audio_base64,
            res.reply_audio_mime_type,
            replyIdx
          );
        }
        return;
      }

      const turnText =
        extracted?.spoken_transcript ||
        (cleanText !== "🎤 Voice message" ? effectiveText : "");
      setRawInputForConfirm((prev) =>
        currentDraftPayload && prev
          ? turnText && !prev.includes(turnText)
            ? `${prev} | ${turnText}`
            : prev
          : turnText || effectiveText
      );
      setDraftAttachments((prev) =>
        currentDraftPayload ? [...prev, ...attachmentMeta] : attachmentMeta
      );

      if (extracted?.citizen_name) {
        setCitizenName(extracted.citizen_name);
      }
      if (extracted?.citizen_contact) {
        setCitizenContact(extracted.citizen_contact);
      }

      const prevCategoryId = draft?.category_id;
      setDraft(extracted);
      if (extracted?.answers && typeof extracted.answers === "object") {
        setDraftAnswers((prev) => ({ ...(prev || {}), ...extracted.answers }));
      }
      if (imageAttachment) {
        setDraftImage({
          ...imageAttachment,
          verification: extracted.image_verification || null,
          verifying: false,
        });
      } else if (currentDraftPayload && draftImage) {
        if (prevCategoryId && prevCategoryId !== extracted.category_id) {
          runImageVerification(
            draftImage,
            extracted.category_id,
            extracted.description
          );
        }
      } else {
        setDraftImage(null);
      }

      const localizedIntro =
        extracted.assistant_reply ||
        (extracted.language === "mr"
          ? `तक्रार मसुदा तयार आहे (${extracted.category_id}: ${extracted.category}). कृपया खालील तपशील तपासून 'Confirm & Submit Grievance' वर क्लिक करा.`
          : extracted.language === "hi"
            ? `शिकायत ड्राफ्ट तैयार है (${extracted.category_id}: ${extracted.category})। कृपया नीचे विवरण जांचकर 'Confirm & Submit Grievance' दबाएं।`
            : `I analyzed your grievance (${extracted.language.toUpperCase()} • ${extracted.category_id}: ${extracted.category}, confidence ${(extracted.confidence * 100).toFixed(0)}%). Please review and confirm the structured card below before I create a ticket.`);

      const replyIdx = userMsgIdx + 1;
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: localizedIntro,
          language: extracted.language || "en",
          audioBase64: res.reply_audio_base64 || null,
          audioMimeType: res.reply_audio_mime_type || "audio/mpeg",
        },
      ]);
      if (wantVoice) {
        speakAssistantText(
          localizedIntro,
          extracted.language || "en",
          res.reply_audio_base64,
          res.reply_audio_mime_type,
          replyIdx
        );
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingDraft(false);
    }
  };

  const handleSendChat = async (e) => {
    e?.preventDefault();
    if ((!inputText.trim() && attachedFiles.length === 0) || loadingDraft) return;
    const text = inputText;
    const files = attachedFiles;
    setInputText("");
    setAttachedFiles([]);
    await runDraftExtraction(text, files);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendChat();
    }
  };

  const runImageVerification = async (
    fileObj,
    targetCategoryId,
    targetDescription
  ) => {
    if (!fileObj?.base64) return;
    setDraftImage({ ...fileObj, verification: null, verifying: true });
    try {
      const vr = await api.verifyImage({
        category_id: targetCategoryId,
        description: targetDescription || rawInputForConfirm || "",
        image_base64: fileObj.base64,
        image_mime_type: fileObj.type,
      });
      setDraftImage((prev) =>
        prev ? { ...prev, verification: vr, verifying: false } : null
      );
    } catch (err) {
      setDraftImage((prev) =>
        prev
          ? {
            ...prev,
            verifying: false,
            verification: {
              verified: false,
              detected_subject: "Verification failed",
              reason: err.message,
            },
          }
          : null
      );
    }
  };

  const handleDraftPhotoUpload = (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !draft) return;
    if (!file.type.startsWith("image/")) {
      setError("Please select a valid image file (JPG, PNG, or WEBP).");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError("Photo size must be under 5 MB.");
      return;
    }
    setError("");
    const reader = new FileReader();
    reader.onload = async () => {
      const resStr = String(reader.result || "");
      const b64 = resStr.includes(",") ? resStr.split(",")[1] : resStr;
      const nextImg = {
        name: file.name,
        type: file.type,
        size: file.size,
        base64: b64,
        dataUrl: resStr,
      };
      await runImageVerification(nextImg, draft.category_id, draft.description);
    };
    reader.readAsDataURL(file);
  };

  const handleSaveUnfinishedDraft = async () => {
    if (!draft || savingDraft) return;
    setSavingDraft(true);
    setError("");
    setDraftNotice("");
    try {
      const res = await api.saveDraft({
        draft_id: activeDraftId || undefined,
        user_email: user?.email || citizenEmail || "",
        messages: messages.map((m) => ({ role: m.role, text: m.text })),
        draft: {
          ...draft,
          citizen_name: citizenName,
          citizen_contact: citizenContact,
          citizen_email: citizenEmail,
          raw_input: rawInputForConfirm,
        },
        answers: draftAnswers,
        attachments_meta: draftAttachments,
      });
      setActiveDraftId(res.draft_id);
      setDraftNotice(`Saved draft ${res.draft_id} — resume anytime without starting over.`);
      await loadSavedDrafts();
    } catch (err) {
      setError(err.message || "Could not save draft.");
    } finally {
      setSavingDraft(false);
    }
  };

  const handleResumeSavedDraft = (saved) => {
    setSelectedTicket(null);
    setLastSubmittedResult(null);
    setError("");
    setActiveDraftId(saved.draft_id);
    setMessages(Array.isArray(saved.messages) ? saved.messages : []);
    const dObj = saved.draft && typeof saved.draft === "object" ? saved.draft : {};
    setDraft(dObj);
    setDraftAnswers(saved.answers && typeof saved.answers === "object" ? saved.answers : {});
    if (dObj.citizen_name) setCitizenName(dObj.citizen_name);
    if (dObj.citizen_contact) setCitizenContact(dObj.citizen_contact);
    if (dObj.citizen_email) setCitizenEmail(dObj.citizen_email);
    if (dObj.raw_input) setRawInputForConfirm(dObj.raw_input);
    setDraftAttachments(Array.isArray(saved.attachments_meta) ? saved.attachments_meta : []);
    setDraftNotice(`Resumed saved draft ${saved.draft_id}.`);
  };

  const handleDeleteSavedDraft = async (draftId) => {
    try {
      await api.deleteDraft(draftId);
      if (activeDraftId === draftId) setActiveDraftId(null);
      await loadSavedDrafts();
    } catch {
      // Ignore error
    }
  };

  const queueOfflinePayload = (confirmPayload, reasonText) => {
    const item = {
      idempotency_key: confirmPayload.idempotency_key,
      created_at: new Date().toISOString(),
      category_id: confirmPayload.category_id,
      summary: confirmPayload.description || confirmPayload.raw_input || "Pending civic grievance",
      payload: confirmPayload,
    };
    setPendingQueue((prev) => {
      const next = prev.some((x) => x.idempotency_key === item.idempotency_key)
        ? prev
        : [item, ...prev];
      persistPendingQueue(next);
      return next;
    });
    setDraft(null);
    setDraftImage(null);
    setOfflineNotice(reasonText);
  };

  const finalizeSubmittedTicket = async (res, viaRetry = false) => {
    setLastSubmittedResult(res);
    if (res?.ticket?.ticket_id) {
      setSessionTicketIds((prev) =>
        prev.includes(res.ticket.ticket_id) ? prev : [res.ticket.ticket_id, ...prev]
      );
    }
    setDraft(null);
    setDraftAnswers({});
    setActiveDraftId(null);
    setDraftAttachments([]);
    setDraftImage(null);
    setDraftNotice("");
    const confirmLang = res.ticket?.language || "en";
    const confirmMsg = viaRetry
      ? `Queued submission synced cleanly as ${res.ticket.ticket_id} (replayed=${Boolean(res.replayed)}; zero duplicates created).`
      : confirmLang === "mr"
        ? `तुमची तक्रार ${res.ticket.ticket_id} यशस्वीरित्या नोंदवली गेली आहे. तुम्हाला Email आणि SMS द्वारे पुष्टी पाठवली आहे आणि लवकरच पुढील अपडेट्स मिळतील.`
        : confirmLang === "hi"
          ? `आपकी शिकायत ${res.ticket.ticket_id} सफलतापूर्वक दर्ज हो गई है। आपको Email और SMS के माध्यम से पुष्टि भेज दी गई है और जल्द ही आगे के अपडेट मिलेंगे।`
          : `Ticket ${res.ticket.ticket_id} has been submitted! Email & SMS confirmations have been sent, and you will receive updates as soon as possible.`;
    const msgIdx = messages.length;
    setMessages((prev) => [
      ...prev,
      {
        role: "assistant",
        text: confirmMsg,
        language: confirmLang,
      },
    ]);
    if (voiceReplyEnabled && !viaRetry) {
      speakAssistantText(confirmMsg, confirmLang, null, "audio/mpeg", msgIdx);
    }
    await Promise.all([onDataChanged(), loadSavedDrafts()]);
  };

  const handleConfirmSubmit = async () => {
    if (!draft || submitting) return;
    setError("");
    setOfflineNotice("");
    setSubmitting(true);
    const mergedAttachments =
      draftImage && !draftAttachments.some((a) => a.name === draftImage.name)
        ? [
          ...draftAttachments,
          {
            name: draftImage.name,
            type: draftImage.type,
            size: draftImage.size,
          },
        ]
        : draftAttachments;

    const confirmPayload = {
      citizen_name: citizenName,
      citizen_contact: [citizenContact, citizenEmail].filter(Boolean).join(" | "),
      citizen_email: citizenEmail,
      citizen_phone: citizenContact,
      raw_input: rawInputForConfirm,
      language: draft.language,
      category_id: draft.category_id,
      description: draft.description,
      location: draft.location || "",
      taluka: draft.taluka || "",
      urgency: draft.urgency,
      sentiment: draft.sentiment,
      confidence: Number(draft.confidence) || 0.85,
      model_used: draft.model_used || "deterministic-offline-fallback",
      image_base64: draftImage?.base64 || null,
      image_mime_type: draftImage?.type || null,
      attachments: mergedAttachments,
      answers_json: draftAnswers,
      idempotency_key: makeIdempotencyKey(),
      draft_id: activeDraftId || undefined,
    };

    if (offlineSimulated || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      queueOfflinePayload(
        confirmPayload,
        `Network is offline — grievance queued locally with idempotency key ${confirmPayload.idempotency_key}. Retrying later will create strictly 1 ticket.`
      );
      setSubmitting(false);
      return;
    }

    try {
      const res = await api.confirmGrievance(confirmPayload);
      await finalizeSubmittedTicket(res, false);
    } catch (err) {
      if (!err?.status) {
        queueOfflinePayload(
          confirmPayload,
          `Connection interrupted during submit — saved to offline retry queue (${confirmPayload.idempotency_key}). No data lost.`
        );
      } else {
        setError(err.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryPendingItem = useCallback(
    async (targetKey = null) => {
      if (retryingQueue || offlineSimulated) return;
      const targets = targetKey
        ? pendingQueue.filter((item) => item.idempotency_key === targetKey)
        : pendingQueue;
      if (targets.length === 0) return;
      setRetryingQueue(true);
      setError("");
      let latestRes = null;
      const succeededKeys = new Set();
      try {
        for (const item of targets) {
          const res = await api.confirmGrievance(item.payload);
          succeededKeys.add(item.idempotency_key);
          latestRes = res;
        }
        setPendingQueue((prev) => {
          const next = prev.filter((item) => !succeededKeys.has(item.idempotency_key));
          persistPendingQueue(next);
          return next;
        });
        if (latestRes) {
          await finalizeSubmittedTicket(latestRes, true);
          setOfflineNotice(
            `Offline queue synced cleanly (${succeededKeys.size} item): matched Ticket ${latestRes.ticket?.ticket_id}, replayed=${Boolean(latestRes.replayed)}.`
          );
        }
      } catch (err) {
        setError(err.message || "Retry failed; queued payload stays safe with the same idempotency key.");
      } finally {
        setRetryingQueue(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendingQueue, retryingQueue, offlineSimulated]
  );

  useEffect(() => {
    const onBackOnline = () => {
      if (!offlineSimulated && pendingQueue.length > 0) {
        handleRetryPendingItem(null);
      }
    };
    window.addEventListener("online", onBackOnline);
    return () => window.removeEventListener("online", onBackOnline);
  }, [offlineSimulated, pendingQueue.length, handleRetryPendingItem]);

  const handleSubmitFollowupAnswers = async (ticketId, answersObj) => {
    setError("");
    const res = await api.submitFollowupAnswers(ticketId, {
      answers_json: answersObj,
    });
    if (selectedTicket?.ticket_id === ticketId) {
      setSelectedTicket(res.ticket);
    }
    if (lastSubmittedResult?.ticket?.ticket_id === ticketId) {
      setLastSubmittedResult((prev) =>
        prev ? { ...prev, ticket: res.ticket } : prev
      );
    }
    await onDataChanged();
    return res;
  };

  const handleVerifyIdempotentRetry = async (ticket) => {
    if (!ticket?.idempotency_key) return;
    setError("");
    const res = await api.confirmGrievance({
      citizen_name: ticket.citizen_name || citizenName || "Citizen",
      raw_input: ticket.raw_input || ticket.description || "Idempotency verification check",
      category_id: ticket.category_id || "C001",
      description: ticket.description || "Idempotency verification check",
      idempotency_key: ticket.idempotency_key,
    });
    setOfflineNotice(
      `Idempotent Retry Verified: Server returned same Ticket ${res.ticket?.ticket_id} (replayed=${Boolean(res.replayed)}, 0 duplicates created).`
    );
  };

  const handleSimulateDuplicateReport = async (ticket) => {
    const duplicateRaw = `Repeated citizen report: ${ticket.description || ticket.raw_input} (urgent follow-up)`;
    await runDraftExtraction(duplicateRaw, []);
  };

  const handleDisputeSubmit = async (ticketId) => {
    if (!disputeReason.trim() || disputing) return;
    setError("");
    setDisputing(true);
    try {
      const res = await api.disputeGrievance(ticketId, {
        reason: disputeReason.trim(),
      });
      setDisputeTicketId(null);
      setDisputeReason("");
      if (selectedTicket?.ticket_id === ticketId) {
        setSelectedTicket(res.ticket);
      }
      if (lastSubmittedResult?.ticket?.ticket_id === ticketId) {
        setLastSubmittedResult((prev) =>
          prev ? { ...prev, ticket: res.ticket } : prev
        );
      }
      await onDataChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setDisputing(false);
    }
  };

  const handleConfirmResolution = async (ticketId) => {
    if (confirmingResolution) return;
    setError("");
    setConfirmingResolution(true);
    try {
      const res = await api.confirmResolution(ticketId, {
        citizen_feedback: "Confirmed resolved by citizen.",
      });
      if (selectedTicket?.ticket_id === ticketId) {
        setSelectedTicket(res.ticket);
      }
      if (lastSubmittedResult?.ticket?.ticket_id === ticketId) {
        setLastSubmittedResult((prev) =>
          prev ? { ...prev, ticket: res.ticket } : prev
        );
      }
      await onDataChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setConfirmingResolution(false);
    }
  };

  const categories = metadata?.categories || [];
  const talukas = metadata?.talukas || [];

  const activeDisplayedTicket = selectedTicket || lastSubmittedResult?.ticket || null;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex h-[calc(100vh-145px)] min-h-[620px]">
      {/* Collapsible ChatGPT-Style Left Sidebar */}
      {sidebarOpen && (
        <aside className="w-72 sm:w-80 border-r border-slate-200 bg-slate-50 flex flex-col shrink-0">
          <div className="p-3 border-b border-slate-200 space-y-2">
            <button
              type="button"
              onClick={startNewChat}
              className="w-full inline-flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 text-xs font-semibold text-slate-800 shadow-xs transition"
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="w-4 h-4 text-indigo-600" />
                New Grievance Chat
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                Reset
              </span>
            </button>

            <input
              type="text"
              value={ticketSearch}
              onChange={(e) => setTicketSearch(e.target.value)}
              placeholder="Search Ticket ID, Incident, Taluka..."
              className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-4">
            {/* Saved Unfinished Drafts (Extension 05) */}
            {savedDrafts.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600">
                    Saved Unfinished Drafts ({savedDrafts.length})
                  </span>
                </div>
                <div className="space-y-1.5">
                  {savedDrafts.map((sd) => (
                    <div
                      key={sd.draft_id}
                      className="p-2 rounded-xl border border-indigo-200 bg-indigo-50/50 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono text-[10px] font-semibold text-indigo-700">
                          {sd.draft_id}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleDeleteSavedDraft(sd.draft_id)}
                          title="Discard draft"
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-700 line-clamp-1">
                        {sd.draft?.description || sd.draft?.raw_input || "Saved grievance draft"}
                      </p>
                      {(sd.reminder_sent_at || sd.flagged_for_human_at) && (
                        <div className="text-[10px] font-semibold text-amber-800">
                          {sd.flagged_for_human_at
                            ? "Urgent reminder sent — human follow-up flagged (not closed)"
                            : "Gentle reminder sent — resume anytime"}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => handleResumeSavedDraft(sd)}
                        className="w-full py-1 rounded-lg bg-white border border-indigo-200 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold transition"
                      >
                        Resume Draft
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Citizen Ticket History */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Citizen Ticket Tracker ({filteredTrackerTickets.length})
                </span>
              </div>

              {filteredTrackerTickets.length === 0 ? (
                <div className="text-xs text-slate-400 px-2 py-4 text-center border border-dashed border-slate-200 rounded-xl">
                  No tickets yet
                </div>
              ) : (
                <div className="space-y-1.5">
                  {filteredTrackerTickets.map((t) => (
                    <button
                      key={t.ticket_id}
                      type="button"
                      onClick={() => setSelectedTicket(t)}
                      className={`w-full text-left p-2.5 rounded-xl border transition space-y-1 ${selectedTicket?.ticket_id === t.ticket_id
                        ? "bg-indigo-50 border-indigo-300"
                        : "bg-white hover:bg-slate-100/70 border-slate-200"
                        }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono text-[11px] font-semibold text-indigo-700 truncate">
                          {t.ticket_id}
                        </span>
                        <StatusPill status={t.status} />
                      </div>
                      <p className="text-xs text-slate-700 line-clamp-1">
                        {t.description || t.raw_input}
                      </p>
                      <div className="flex items-center gap-2 text-[10px] text-slate-500">
                        <span>{t.incident_id} ({t.incident_ticket_count})</span>
                        {t.escalation_alert_sent && (
                          <span className="text-amber-700 font-semibold">
                            • SLA Alert
                          </span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Sidebar Footer: Logged-in User */}
          <div className="p-3 border-t border-slate-200 bg-white flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-xs shrink-0">
              {(user?.name || "C").charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-800 truncate">
                {user?.name || citizenName}
              </div>
              <div className="text-[10px] text-slate-500 truncate">
                {user?.role === "officer" ? "Officer Mode" : "Citizen"} •{" "}
                {user?.taluka || "Nanded"}
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* Main ChatGPT-Style Conversation & Composer Column */}
      <div className="flex-1 flex flex-col min-w-0 bg-white">
        {/* Chat Subheader */}
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2 bg-white">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              title="Toggle Sidebar"
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center">
                <Bot className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Saahayak Grievance Assistant
                </h2>
                <p className="text-[11px] text-slate-500">
                  Marathi • Hindi • Hinglish • English — Voice, Files &amp; Policy Gate
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {pendingQueue.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-semibold">
                {pendingQueue.length} Queued Offline
              </span>
            )}
            <button
              type="button"
              onClick={() => setOfflineSimulated((v) => !v)}
              title="Toggle simulated offline disconnect mode to test idempotent retry queue"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold transition ${offlineSimulated
                ? "bg-rose-50 border-rose-300 text-rose-800"
                : "bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100"
                }`}
            >
              {offlineSimulated ? (
                <>
                  <WifiOff className="w-3.5 h-3.5" />
                  <span>Offline (Simulated)</span>
                </>
              ) : (
                <>
                  <Wifi className="w-3.5 h-3.5" />
                  <span>Online</span>
                </>
              )}
            </button>

            {selectedTicket && (
              <button
                type="button"
                onClick={() => setSelectedTicket(null)}
                className="text-xs font-medium text-indigo-600 hover:underline"
              >
                Back to Active Chat
              </button>
            )}
          </div>
        </div>

        {/* Scrollable ChatGPT Canvas */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
          <div className="max-w-3xl mx-auto space-y-5">
            {offlineNotice && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <WifiOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>{offlineNotice}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setOfflineNotice("")}
                  className="text-amber-700 hover:underline shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}

            {draftNotice && (
              <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-900 flex items-center justify-between gap-2">
                <span>{draftNotice}</span>
                <button
                  type="button"
                  onClick={() => setDraftNotice("")}
                  className="text-indigo-700 hover:underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            {pendingQueue.length > 0 && (
              <div className="p-4 rounded-2xl bg-amber-50/80 border border-amber-300 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-amber-900 flex items-center gap-1.5">
                    <WifiOff className="w-4 h-4 text-amber-700" />
                    Pending Offline Submissions Queue ({pendingQueue.length})
                  </div>
                  <button
                    type="button"
                    disabled={offlineSimulated || retryingQueue}
                    onClick={() => handleRetryPendingItem(null)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${retryingQueue ? "animate-spin" : ""}`} />
                    {retryingQueue
                      ? "Syncing..."
                      : offlineSimulated
                        ? "Switch to Online to Retry"
                        : "Retry All Pending"}
                  </button>
                </div>
                <div className="space-y-2">
                  {pendingQueue.map((item) => (
                    <div
                      key={item.idempotency_key}
                      className="p-3 rounded-xl bg-white border border-amber-200 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-[10px] text-indigo-700">
                          {item.idempotency_key} • {item.category_id}
                        </div>
                        <p className="text-slate-800 font-medium truncate">
                          {item.summary}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={offlineSimulated || retryingQueue}
                        onClick={() => handleRetryPendingItem(item.idempotency_key)}
                        className="shrink-0 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-indigo-600 text-white text-[11px] font-semibold disabled:opacity-40"
                      >
                        Retry Submit
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Ticket Inspection Mode (when clicking a ticket in sidebar) */}
            {selectedTicket ? (
              <TicketSummaryCard
                ticket={selectedTicket}
                metadata={metadata}
                disputeTicketId={disputeTicketId}
                disputeReason={disputeReason}
                disputing={disputing}
                confirmingResolution={confirmingResolution}
                onStartDispute={(tid) => {
                  setDisputeTicketId(disputeTicketId === tid ? null : tid);
                  setDisputeReason("");
                }}
                onDisputeReasonChange={setDisputeReason}
                onSubmitDispute={handleDisputeSubmit}
                onConfirmResolution={handleConfirmResolution}
                onSimulateDuplicate={handleSimulateDuplicateReport}
                onSubmitFollowup={handleSubmitFollowupAnswers}
                onVerifyIdempotent={handleVerifyIdempotentRetry}
              />
            ) : (
              <>
                {/* Welcome Empty State */}
                {messages.length === 0 && !draft && (
                  <div className="py-8 text-center space-y-6">
                    <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-600 flex items-center justify-center">
                      <Sparkles className="w-7 h-7" />
                    </div>
                    <div className="space-y-2">
                      <h3 className="text-xl font-bold text-slate-900">
                        How can Saahayak help you today?
                      </h3>
                      <p className="text-sm text-slate-500 max-w-lg mx-auto">
                        Describe your civic complaint in मराठी, हिंदी, Hinglish, or English,
                        or attach photo, PDF, or audio evidence below.
                      </p>
                    </div>
                  </div>
                )}

                {/* Chat Message Bubbles */}
                {messages.map((msg, i) => (
                  <div
                    key={i}
                    className={`flex items-start gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"
                      }`}
                  >
                    {msg.role === "assistant" && (
                      <div className="w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center shrink-0 mt-0.5">
                        <Bot className="w-4 h-4" />
                      </div>
                    )}
                    <div
                      className={`max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-relaxed space-y-2 ${msg.role === "user"
                        ? "bg-slate-900 text-white rounded-br-sm"
                        : "bg-slate-100 text-slate-800 rounded-bl-sm"
                        }`}
                    >
                      <p>{msg.text}</p>
                      {msg.role === "assistant" && (
                        <div className="flex items-center justify-end pt-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              speakingIdx === i
                                ? stopAudioPlayback()
                                : speakAssistantText(
                                  msg.text,
                                  msg.language || "en",
                                  msg.audioBase64 || null,
                                  msg.audioMimeType || "audio/mpeg",
                                  i
                                )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:text-indigo-900"
                          >
                            {speakingIdx === i ? (
                              <>
                                <VolumeX className="w-3.5 h-3.5" />
                                <span>Stop</span>
                              </>
                            ) : (
                              <>
                                <Volume2 className="w-3.5 h-3.5" />
                                <span>Listen</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {msg.attachments.map((f, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/15 border border-white/20 text-[11px]"
                            >
                              <Paperclip className="w-3 h-3" />
                              {f.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    {msg.role === "user" && (
                      <div className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 flex items-center justify-center shrink-0 mt-0.5">
                        <User className="w-4 h-4" />
                      </div>
                    )}
                  </div>
                ))}

                {loadingDraft && (
                  <div className="flex items-start gap-3">
                    <div className="w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center shrink-0">
                      <Bot className="w-4 h-4 animate-pulse" />
                    </div>
                    <div className="bg-slate-100 rounded-2xl px-4 py-3 text-xs text-slate-500 animate-pulse">
                      Saahayak Intake Agent is analyzing language, category, location, and urgency...
                    </div>
                  </div>
                )}

                {/* Inline Pre-Submission Confirmation Card */}
                {draft && (() => {
                  const t = getConfirmationLocale(draft.language);
                  const isBilingual = t.key !== "en";
                  return (
                    <div className="bg-white rounded-2xl border-2 border-indigo-200 shadow-sm p-5 space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-full">
                            {t.badge}
                          </span>
                          <h3 className="text-base font-semibold text-slate-900 mt-1.5">
                            {t.title}
                          </h3>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {t.subtitle}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 text-xs">
                          <span className="px-2 py-1 rounded-md bg-slate-100 text-slate-700 font-medium">
                            {t.langTag}: {draft.language}
                          </span>
                          <span className="px-2 py-1 rounded-md bg-slate-100 text-slate-700 font-medium">
                            {t.confTag}: {(draft.confidence * 100).toFixed(0)}%
                          </span>
                        </div>
                      </div>

                      {Array.isArray(draft.security_flags) && draft.security_flags.length > 0 && (
                        <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-900">
                          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                          <div>
                            <strong>Security Guardrail:</strong> Untrusted instruction-like phrasing was safely stripped ({draft.security_flags.map((f) => (typeof f === "string" ? f : f.code || f.reason || "BLOCKED")).join(", ")}), while keeping your civic complaint intact.
                          </div>
                        </div>
                      )}

                      {(draft.sensitive || draft.identity_hiding) && (
                        <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                          <div>
                            <span className="font-semibold">
                              {t.sensitiveTitle}
                            </span>{" "}
                            {t.sensitiveBody}
                          </div>
                        </div>
                      )}

                      {(() => {
                        const liveMissing = [];
                        if (!String(draft.taluka || "").trim()) {
                          liveMissing.push(t.missingTaluka);
                        }
                        if (!String(draft.location || "").trim()) {
                          liveMissing.push(t.missingLocation);
                        }
                        if (draft.category_id === "C028") {
                          liveMissing.push(t.missingCategory);
                        }
                        return (
                          liveMissing.length > 0 && (
                            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                              <div className="font-semibold flex items-center gap-1.5">
                                <AlertTriangle className="w-4 h-4 text-amber-600" />
                                {t.missingTitle}
                              </div>
                              <ul className="list-disc pl-5 space-y-0.5">
                                {liveMissing.map((q, idx) => (
                                  <li key={idx}>{q}</li>
                                ))}
                              </ul>
                            </div>
                          )
                        );
                      })()}

                      {draftAttachments.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {draftAttachments.map((f, i) => (
                            <span
                              key={i}
                              className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-700"
                            >
                              <Paperclip className="w-3.5 h-3.5 text-indigo-600" />
                              {f.name}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            {t.citizenName}
                          </label>
                          <input
                            type="text"
                            value={citizenName}
                            onChange={(e) => setCitizenName(e.target.value)}
                            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            {t.phone}
                          </label>
                          <input
                            type="text"
                            value={citizenContact}
                            onChange={(e) => setCitizenContact(e.target.value)}
                            placeholder="+91-98..."
                            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            {t.email}
                          </label>
                          <input
                            type="email"
                            value={citizenEmail}
                            onChange={(e) => setCitizenEmail(e.target.value)}
                            placeholder="citizen@example.com"
                            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            {t.category}
                          </label>
                          <select
                            value={draft.category_id}
                            onChange={(e) => {
                              const nextCat = e.target.value;
                              setDraft({ ...draft, category_id: nextCat });
                              if (draftImage?.base64) {
                                runImageVerification(
                                  draftImage,
                                  nextCat,
                                  draft.description
                                );
                              }
                            }}
                            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                          >
                            {categories.map((c) => (
                              <option key={c.category_id} value={c.category_id}>
                                {c.category_id} — {c.category} ({c.subcategory})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            {t.urgency}
                          </label>
                          <select
                            value={draft.urgency}
                            onChange={(e) =>
                              setDraft({ ...draft, urgency: e.target.value })
                            }
                            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                          >
                            {["CRITICAL", "HIGH", "MEDIUM", "LOW"].map((u) => (
                              <option key={u} value={u}>
                                {t.urgencyLabels[u] || u}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            {t.taluka} {!draft.taluka && <span className="text-amber-600 font-semibold">*</span>}
                          </label>
                          <select
                            value={draft.taluka || ""}
                            onChange={(e) =>
                              setDraft({ ...draft, taluka: e.target.value })
                            }
                            className={`w-full border rounded-lg px-3 py-2 text-sm bg-white ${!draft.taluka
                              ? "border-amber-400 bg-amber-50/30"
                              : "border-slate-300"
                              }`}
                          >
                            <option value="">{t.selectTaluka}</option>
                            {talukas.map((tal) => (
                              <option key={tal} value={tal}>
                                {tal}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            {t.locality} {!draft.location && <span className="text-amber-600 font-semibold">*</span>}
                          </label>
                          <input
                            type="text"
                            value={draft.location || ""}
                            onChange={(e) =>
                              setDraft({ ...draft, location: e.target.value })
                            }
                            placeholder={t.localityPlaceholder}
                            className={`w-full border rounded-lg px-3 py-2 text-sm ${!draft.location
                              ? "border-amber-400 bg-amber-50/30"
                              : "border-slate-300"
                              }`}
                          />
                          {isBilingual && draft.location_local && (
                            <div className="mt-1.5 text-xs text-indigo-800 bg-indigo-50/70 border border-indigo-200/80 rounded-lg px-2.5 py-1.5">
                              <span className="font-semibold">{t.localityLocal}:</span>{" "}
                              {draft.location_local}
                            </div>
                          )}
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            {t.summary}
                          </label>
                          <textarea
                            rows={2}
                            value={draft.description}
                            onChange={(e) =>
                              setDraft({ ...draft, description: e.target.value })
                            }
                            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                          />
                          {isBilingual && (draft.description_local || draft.spoken_transcript) && (
                            <div className="mt-2 rounded-lg border border-indigo-200/80 bg-indigo-50/60 px-3 py-2 text-xs text-slate-800">
                              <div className="font-semibold text-indigo-800 mb-0.5">
                                {t.summaryLocal}:
                              </div>
                              <div>{draft.description_local || draft.spoken_transcript}</div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Dynamic Schema Fields from Active Policy Pack (fields.csv) */}
                      {(() => {
                        const catMeta = categories.find((c) => c.category_id === draft.category_id);
                        const reqFieldIds = Array.isArray(catMeta?.required_fields)
                          ? catMeta.required_fields
                          : Array.isArray(draft.required_fields)
                            ? draft.required_fields
                            : [];
                        const fieldDefsMap = new Map(
                          (metadata?.fields || []).map((f) => [f.field_id, f])
                        );
                        const fieldsToShow = reqFieldIds
                          .map((fid) => fieldDefsMap.get(fid) || { field_id: fid, label: fid, field_type: "text", required: true })
                          .filter(Boolean);
                        if (fieldsToShow.length === 0) return null;
                        return (
                          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <div className="text-xs font-bold uppercase tracking-wider text-slate-700">
                                Policy-Required Category Fields ({metadata?.active_policy_version || "V1"})
                              </div>
                              <span className="text-[11px] text-slate-500">
                                Optional pre-fill now, or follow up later on same ID
                              </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              {fieldsToShow.map((fdef) => (
                                <DynamicFieldInput
                                  key={fdef.field_id}
                                  field={fdef}
                                  value={draftAnswers[fdef.field_id] ?? ""}
                                  onChange={(val) =>
                                    setDraftAnswers((prev) => ({ ...prev, [fdef.field_id]: val }))
                                  }
                                />
                              ))}
                            </div>
                          </div>
                        );
                      })()}

                      {/* Photo Verification Recommendation Box */}
                      {(() => {
                        const imgRequired =
                          (metadata?.image_required_categories || []).includes(
                            draft.category_id
                          ) || Boolean(draft.requires_image_verification);
                        const expectedHint =
                          metadata?.image_verification_criteria?.[
                          draft.category_id
                          ] || draft.expected_visual_evidence;
                        const vr = draftImage?.verification;
                        const isVerified = Boolean(vr?.verified);
                        const isVerifying = Boolean(draftImage?.verifying);

                        return (
                          <div
                            className={`rounded-xl border p-3.5 text-xs space-y-2.5 ${isVerified
                              ? "bg-emerald-50/70 border-emerald-200"
                              : imgRequired
                                ? "bg-amber-50/70 border-amber-200"
                                : "bg-slate-50 border-slate-200"
                              }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 font-semibold text-slate-800">
                                <ImageIcon className="w-4 h-4 text-indigo-600" />
                                <span>{t.photoTitle}</span>
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${isVerified
                                    ? "bg-emerald-100 text-emerald-800"
                                    : imgRequired
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-slate-200 text-slate-700"
                                    }`}
                                >
                                  {isVerified
                                    ? t.photoVerified
                                    : imgRequired
                                      ? t.photoRecommended
                                      : t.photoOptional}
                                </span>
                              </div>

                              <div className="flex items-center gap-2">
                                <input
                                  ref={draftImageInputRef}
                                  type="file"
                                  accept="image/*"
                                  onChange={handleDraftPhotoUpload}
                                  className="hidden"
                                />
                                {draftImage?.base64 && (
                                  <button
                                    type="button"
                                    disabled={isVerifying}
                                    onClick={() =>
                                      runImageVerification(
                                        draftImage,
                                        draft.category_id,
                                        draft.description
                                      )
                                    }
                                    className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-medium disabled:opacity-50"
                                  >
                                    {t.reverify}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isVerifying}
                                  onClick={() =>
                                    draftImageInputRef.current?.click()
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold disabled:opacity-50"
                                >
                                  <ImageIcon className="w-3.5 h-3.5" />
                                  <span>
                                    {draftImage ? t.replacePhoto : t.uploadPhoto}
                                  </span>
                                </button>
                              </div>
                            </div>

                            {imgRequired && expectedHint && (
                              <p className="text-slate-600">
                                {t.photoHintPrefix} <strong>{expectedHint}</strong>. {t.photoAdvisoryNote}
                              </p>
                            )}

                            {draftImage?.dataUrl && (
                              <div className="flex items-start gap-3 pt-1">
                                <img
                                  src={draftImage.dataUrl}
                                  alt={draftImage.name}
                                  className="w-20 h-20 object-cover rounded-lg border border-slate-300 shrink-0"
                                />
                                <div className="space-y-1 flex-1">
                                  <div className="font-medium text-slate-800">
                                    {draftImage.name}
                                  </div>
                                  {isVerifying && (
                                    <div className="text-indigo-700 font-medium">
                                      {t.photoChecking}
                                    </div>
                                  )}
                                  {vr && !isVerifying && (
                                    <div
                                      className={
                                        vr.verified
                                          ? "text-emerald-800 space-y-0.5"
                                          : "text-rose-700 space-y-0.5"
                                      }
                                    >
                                      <div className="font-semibold">
                                        {vr.verified
                                          ? `${t.photoMatchLabel} (${((vr.confidence || 0) * 100).toFixed(0)}%)`
                                          : t.photoMismatchLabel}
                                        {vr.detected_subject
                                          ? ` — ${vr.detected_subject}`
                                          : ""}
                                      </div>
                                      {(vr.is_ai_generated || vr.has_watermark_or_stock) && (
                                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                                          {vr.is_ai_generated && (
                                            <span className="px-2 py-0.5 rounded bg-rose-100 border border-rose-300 text-rose-800 text-[10px] font-bold">
                                              AI-Generated Image Cues
                                            </span>
                                          )}
                                          {vr.has_watermark_or_stock && (
                                            <span className="px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold">
                                              Stock / Watermarked Photo
                                            </span>
                                          )}
                                        </div>
                                      )}
                                      <div>{vr.reason}</div>
                                      {vr.forensic_notes && (
                                        <div className="text-[11px] opacity-85">
                                          Forensics: {vr.forensic_notes}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                        <button
                          type="button"
                          disabled={savingDraft}
                          onClick={handleSaveUnfinishedDraft}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-xs font-semibold text-indigo-800 disabled:opacity-50"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>{savingDraft ? "Saving..." : "Save Draft to Resume Later"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDraft(null);
                            setDraftImage(null);
                          }}
                          className="px-4 py-2 rounded-xl border border-slate-300 text-sm text-slate-700 hover:bg-slate-50"
                        >
                          {t.cancel}
                        </button>
                        <button
                          type="button"
                          disabled={submitting || Boolean(draftImage?.verifying)}
                          onClick={handleConfirmSubmit}
                          className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>
                            {submitting ? t.submitting : t.submit}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* Inline Submitted Ticket Result Card */}
                {activeDisplayedTicket && !draft && (
                  <TicketSummaryCard
                    ticket={activeDisplayedTicket}
                    metadata={metadata}
                    extraResult={lastSubmittedResult}
                    disputeTicketId={disputeTicketId}
                    disputeReason={disputeReason}
                    disputing={disputing}
                    confirmingResolution={confirmingResolution}
                    onStartDispute={(tid) => {
                      setDisputeTicketId(disputeTicketId === tid ? null : tid);
                      setDisputeReason("");
                    }}
                    onDisputeReasonChange={setDisputeReason}
                    onSubmitDispute={handleDisputeSubmit}
                    onConfirmResolution={handleConfirmResolution}
                    onSimulateDuplicate={handleSimulateDuplicateReport}
                    onSubmitFollowup={handleSubmitFollowupAnswers}
                    onVerifyIdempotent={handleVerifyIdempotentRetry}
                  />
                )}
              </>
            )}

            <div ref={chatEndRef} />
          </div>
        </div>

        {/* Error Toast */}
        {error && (
          <div className="max-w-3xl w-full mx-auto px-4 pb-2">
            <div className="px-3.5 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          </div>
        )}

        {/* ChatGPT-Style Floating Bottom Composer */}
        <div className="px-4 sm:px-6 pb-4 pt-2 bg-white border-t border-slate-100">
          <form
            onSubmit={handleSendChat}
            className="max-w-3xl mx-auto rounded-2xl border border-slate-300 bg-slate-50/70 focus-within:bg-white focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-100 shadow-sm p-3 transition"
          >
            {/* Attached File Pills */}
            {attachedFiles.length > 0 && (
              <div className="flex flex-wrap gap-2 pb-2.5 mb-2 border-b border-slate-200">
                {attachedFiles.map((f, idx) => (
                  <div
                    key={idx}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white border border-slate-200 text-xs text-slate-700 shadow-2xs"
                  >
                    {f.type.startsWith("image/") ? (
                      <ImageIcon className="w-3.5 h-3.5 text-indigo-600" />
                    ) : f.type.startsWith("audio/") ? (
                      <FileAudio className="w-3.5 h-3.5 text-amber-600" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-slate-600" />
                    )}
                    <span className="max-w-[160px] truncate font-medium">
                      {f.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeAttachment(idx)}
                      className="text-slate-400 hover:text-rose-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Message Saahayak in मराठी, हिंदी, or English (Enter to send, Shift+Enter for new line)..."
              className="w-full resize-none bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none px-1"
            />

            {/* Composer Toolbar: Attach Files + Language + Mic + Send */}
            <div className="flex items-center justify-between gap-2 pt-2">
              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/*,application/pdf,audio/*,.doc,.docx,.txt"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach photos, PDFs, documents, or audio"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-xs font-medium text-slate-700 transition"
                >
                  <Paperclip className="w-3.5 h-3.5 text-indigo-600" />
                  <span className="hidden sm:inline">Attach Files</span>
                </button>

                <select
                  value={speechLang}
                  onChange={(e) => setSpeechLang(e.target.value)}
                  className="text-xs border border-slate-200 rounded-xl px-2.5 py-1.5 bg-white text-slate-700 focus:outline-none"
                >
                  {SPEECH_LANGS.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => {
                    if (voiceReplyEnabled) stopAudioPlayback();
                    setVoiceReplyEnabled((v) => !v);
                  }}
                  title="Toggle spoken voice replies from Saahayak"
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-medium transition ${voiceReplyEnabled
                    ? "bg-indigo-50 border-indigo-200 text-indigo-700"
                    : "bg-white border-slate-200 text-slate-500 hover:bg-slate-100"
                    }`}
                >
                  {voiceReplyEnabled ? (
                    <Volume2 className="w-3.5 h-3.5" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">
                    {voiceReplyEnabled ? "Voice On" : "Voice Off"}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                {listening && (
                  <span className="text-[11px] font-medium text-rose-600 animate-pulse hidden sm:inline">
                    Recording... click mic to send
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleToggleSpeech}
                  title={
                    listening
                      ? "Stop recording and send voice message"
                      : `Speak using browser default mic (${speechLang})`
                  }
                  className={`p-2 rounded-xl border transition ${listening
                    ? "bg-rose-600 text-white border-rose-600 animate-pulse"
                    : "bg-white hover:bg-slate-100 text-slate-700 border-slate-200"
                    }`}
                >
                  {listening ? (
                    <MicOff className="w-4 h-4" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </button>

                <button
                  type="submit"
                  disabled={
                    loadingDraft ||
                    (!inputText.trim() && attachedFiles.length === 0)
                  }
                  title="Send grievance"
                  className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white transition disabled:opacity-40"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

function TicketSummaryCard({
  ticket,
  metadata,
  extraResult,
  disputeTicketId,
  disputeReason,
  disputing,
  confirmingResolution,
  onStartDispute,
  onDisputeReasonChange,
  onSubmitDispute,
  onConfirmResolution,
  onSimulateDuplicate,
  onSubmitFollowup,
  onVerifyIdempotent,
}) {
  const [followupValues, setFollowupValues] = useState({});
  const [savingFollowup, setSavingFollowup] = useState(false);
  const [followupMsg, setFollowupMsg] = useState("");
  const [showTimeline, setShowTimeline] = useState(false);
  const [timelineData, setTimelineData] = useState(null);
  const [loadingTimeline, setLoadingTimeline] = useState(false);

  useEffect(() => {
    const existingAns = ticket?.answers && typeof ticket.answers === "object" ? ticket.answers : {};
    const initial = {};
    (ticket?.missing_fields || []).forEach((m) => {
      initial[m.field_id] = existingAns[m.field_id] ?? "";
    });
    setFollowupValues(initial);
    setFollowupMsg("");
    setTimelineData(null);
  }, [ticket?.ticket_id, ticket?.missing_fields?.length]);

  const fieldDefsMap = useMemo(() => {
    const mp = new Map();
    (metadata?.fields || []).forEach((f) => mp.set(f.field_id, f));
    return mp;
  }, [metadata]);

  const handleFollowupSubmit = async (e) => {
    e.preventDefault();
    if (!onSubmitFollowup || savingFollowup) return;
    setSavingFollowup(true);
    setFollowupMsg("");
    try {
      const res = await onSubmitFollowup(ticket.ticket_id, followupValues);
      setFollowupMsg(
        res.valid
          ? `Updated fields saved onto ${ticket.ticket_id}. All required fields valid.`
          : `Saved on ${ticket.ticket_id}. ${res.missing_fields?.length || 0} field(s) still pending.`
      );
    } catch (err) {
      setFollowupMsg(err.message || "Could not submit answers.");
    } finally {
      setSavingFollowup(false);
    }
  };

  const handleToggleTimeline = async () => {
    const next = !showTimeline;
    setShowTimeline(next);
    if (next && !timelineData) {
      setLoadingTimeline(true);
      try {
        const res = await api.ticketTimeline(ticket.ticket_id);
        setTimelineData(res);
      } finally {
        setLoadingTimeline(false);
      }
    }
  };

  const securityFlags = Array.isArray(ticket.security_flags) ? ticket.security_flags : [];
  const missingFields = Array.isArray(ticket.missing_fields) ? ticket.missing_fields : [];
  const linkedTasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-bold text-indigo-700 bg-white px-2.5 py-1 rounded-lg border border-indigo-200">
            {ticket.ticket_id}
          </span>
          <StatusPill status={ticket.status} />
          <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-[10px] font-semibold text-slate-600">
            Policy {ticket.policy_version || "V1"} • L{ticket.escalation_level || 1}
          </span>
        </div>
        {extraResult?.trace_id && (
          <span className="font-mono text-[11px] text-slate-500">
            Trace: {extraResult.trace_id}
          </span>
        )}
      </div>

      <p className="text-sm font-medium text-slate-900">
        {ticket.description || ticket.raw_input}
      </p>

      <div className="flex flex-wrap gap-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-white border border-slate-200 text-slate-700">
          <Layers className="w-3.5 h-3.5 text-indigo-500" />
          {ticket.incident_id} ({ticket.incident_ticket_count} ticket
          {ticket.incident_ticket_count === 1 ? "" : "s"})
        </span>
        {ticket.identity_hiding && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
            <Lock className="w-3.5 h-3.5" />
            {ticket.citizen_name}
          </span>
        )}
        {ticket.escalation_alert_sent && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 font-semibold">
            <Clock className="w-3.5 h-3.5" />
            SLA Alert ({Math.round((ticket.predicted_breach_risk || 0) * 100)}%)
          </span>
        )}
        {ticket.human_intervention_required && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-purple-50 border border-purple-200 text-purple-800 font-semibold">
            <AlertCircle className="w-3.5 h-3.5" />
            Human Intervention Flagged
          </span>
        )}
      </div>

      {securityFlags.length > 0 && (
        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-900 flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            <strong>Security Guardrail:</strong> Adversarial / privilege-override text in complaint was blocked ({securityFlags.map((f) => (typeof f === "string" ? f : f.code || f.reason || "BLOCKED")).join(", ")}) while keeping this genuine grievance active.
          </span>
        </div>
      )}

      {ticket.citizen_reminder_sent_at && (
        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
          <strong>Urgent Follow-Up Needed:</strong> We haven&apos;t heard back from you yet. Please provide the requested fields below — silence will <strong>never</strong> auto-close or mark your complaint resolved.
        </div>
      )}

      {ticket.attachments && ticket.attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {ticket.attachments.map((f, idx) => (
            <span
              key={idx}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] text-slate-700"
            >
              <Paperclip className="w-3 h-3 text-indigo-500" />
              {f.name}
            </span>
          ))}
        </div>
      )}

      <div className="text-xs text-slate-600 space-y-1">
        <p>
          <strong>Department:</strong> {ticket.department_name || ticket.department_id} •{" "}
          <strong>Owner (Level {ticket.escalation_level || 1}):</strong>{" "}
          {ticket.escalation_owner || ticket.assignee}
        </p>
        {(ticket.level_deadline_at || ticket.sla_deadline) && (
          <p className="text-[11px] text-slate-500">
            <strong>Original Created:</strong> {String(ticket.created_at || "").slice(0, 16) || "Now"} •{" "}
            <strong>SLA / Level Deadline:</strong>{" "}
            {String(ticket.level_deadline_at || ticket.sla_deadline).slice(0, 16)}
          </p>
        )}
        {ticket.policy_gate_reason && (
          <p>
            <strong>Policy Gate:</strong> {ticket.policy_gate_reason}
          </p>
        )}
      </div>

      {/* Extension 01: Request ONLY Missing / Invalid Dynamic Fields on Existing Open Ticket */}
      {missingFields.length > 0 && onSubmitFollowup && (
        <form
          onSubmit={handleFollowupSubmit}
          className="p-3.5 rounded-xl bg-amber-50/80 border border-amber-300 space-y-2.5 text-xs"
        >
          <div className="font-bold text-amber-950">
            Updated Policy ({ticket.policy_version || "V1"}) Requires Additional Field(s) — Same Ticket ID {ticket.ticket_id} Preserved
          </div>
          <p className="text-[11px] text-amber-900">
            Only the missing or invalid items below are needed. You do not need to re-file your grievance.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {missingFields.map((mf) => {
              const defObj = fieldDefsMap.get(mf.field_id) || mf;
              return (
                <DynamicFieldInput
                  key={mf.field_id}
                  field={{ ...defObj, required: true }}
                  value={followupValues[mf.field_id] ?? ""}
                  missingNote={mf.reason}
                  onChange={(val) =>
                    setFollowupValues((prev) => ({ ...prev, [mf.field_id]: val }))
                  }
                />
              );
            })}
          </div>
          {followupMsg && (
            <div className="text-[11px] font-semibold text-emerald-800">{followupMsg}</div>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingFollowup}
              className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs disabled:opacity-50"
            >
              {savingFollowup ? "Updating..." : `Update Only Missing Fields on ${ticket.ticket_id}`}
            </button>
          </div>
        </form>
      )}

      {/* Extension 03: Linked Department Task Dependencies */}
      {linkedTasks.length > 0 && (
        <div className="p-3 rounded-xl bg-white border border-slate-200 space-y-1.5 text-xs">
          <div className="font-bold text-slate-700">
            Linked Department Tasks ({linkedTasks.filter((t) => t.status === "COMPLETED").length}/{linkedTasks.length} Completed)
          </div>
          <div className="space-y-1">
            {linkedTasks.map((tk) => (
              <div
                key={tk.task_id}
                className="flex items-center justify-between gap-2 text-[11px] py-1 border-b border-slate-100 last:border-b-0"
              >
                <div className="min-w-0">
                  <span className="font-medium text-slate-800">{tk.title}</span>
                  <span className="ml-1.5 text-slate-500">({tk.owner_department_name})</span>
                </div>
                <span
                  className={`shrink-0 px-2 py-0.5 rounded-full font-bold text-[10px] ${tk.status === "COMPLETED"
                    ? "bg-emerald-100 text-emerald-800"
                    : tk.status === "BLOCKED"
                      ? "bg-amber-100 text-amber-800"
                      : "bg-indigo-100 text-indigo-800"
                    }`}
                >
                  {tk.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {extraResult?.action_result?.notifications && (
        <div className="rounded-xl bg-emerald-50/80 border border-emerald-200 p-3.5 space-y-2 text-xs text-emerald-950">
          <div className="font-semibold flex items-center gap-1.5 text-emerald-800">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            Email &amp; SMS Confirmation Dispatched
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {extraResult.action_result.notifications.email && (
              <div className="bg-white rounded-lg border border-emerald-200/80 p-2.5 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <Mail className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Email ({extraResult.action_result.notifications.email.to})</span>
                </div>
                <div className="text-[11px] font-medium text-slate-700">
                  {extraResult.action_result.notifications.email.subject}
                </div>
                <p className="text-[11px] text-slate-600 whitespace-pre-line line-clamp-4">
                  {extraResult.action_result.notifications.email.message}
                </p>
              </div>
            )}
            {extraResult.action_result.notifications.sms && (
              <div className="bg-white rounded-lg border border-emerald-200/80 p-2.5 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <Phone className="w-3.5 h-3.5 text-emerald-600" />
                  <span>SMS ({extraResult.action_result.notifications.sms.to})</span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {extraResult.action_result.notifications.sms.message}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {ticket.resolution_text && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          <strong>AI / Officer Resolution:</strong> {ticket.resolution_text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {ticket.status === "Resolved" && (
          <button
            type="button"
            disabled={confirmingResolution}
            onClick={() => onConfirmResolution(ticket.ticket_id)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {confirmingResolution ? "Confirming..." : "Confirm Resolution"}
          </button>
        )}
        {ticket.status !== "DISPUTED_REOPENED" && (
          <button
            type="button"
            onClick={() => onStartDispute(ticket.ticket_id)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 transition"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Dispute Resolution
          </button>
        )}
        {ticket.category_id === "C001" && (
          <button
            type="button"
            onClick={() => onSimulateDuplicate(ticket)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 transition"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Simulate 2nd Citizen Duplicate
          </button>
        )}
        {ticket.idempotency_key && onVerifyIdempotent && (
          <button
            type="button"
            onClick={() => onVerifyIdempotent(ticket)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Verify Safe Retry (Same Key)
          </button>
        )}
        <button
          type="button"
          onClick={handleToggleTimeline}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 transition"
        >
          <History className="w-3.5 h-3.5" />
          {showTimeline ? "Hide Timeline" : "Full Timeline"}
        </button>
      </div>

      {showTimeline && (
        <div className="p-3 rounded-xl bg-white border border-slate-200 space-y-2 text-xs">
          <div className="font-bold text-slate-700">
            Unified Audit &amp; Escalation Timeline ({ticket.ticket_id})
          </div>
          {loadingTimeline ? (
            <div className="text-slate-500">Loading timeline...</div>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {(timelineData?.audit_timeline || []).map((ev) => (
                <div
                  key={ev.id}
                  className="p-2 rounded-lg bg-slate-50 border border-slate-100 space-y-0.5"
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-bold text-indigo-700">{ev.action_type}</span>
                    <span className="text-slate-400">
                      {ev.actor} • {String(ev.timestamp || "").slice(0, 19).replace("T", " ")}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-700">{ev.reasoning}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {disputeTicketId === ticket.ticket_id && (
        <div className="pt-2 space-y-2 border-t border-slate-200">
          <input
            type="text"
            value={disputeReason}
            onChange={(e) => onDisputeReasonChange(e.target.value)}
            placeholder="Why are you disputing this resolution?"
            className="w-full text-xs border border-slate-300 rounded-xl px-3 py-2 bg-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => onStartDispute(ticket.ticket_id)}
              className="text-xs px-3 py-1.5 rounded-lg border border-slate-300 text-slate-600"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={disputing || disputeReason.trim().length < 3}
              onClick={() => onSubmitDispute(ticket.ticket_id)}
              className="text-xs px-3.5 py-1.5 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 disabled:opacity-50"
            >
              {disputing ? "Reopening..." : "Reopen for Human Review"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function StatusPill({ status }) {
  const styles = {
    Resolved: "bg-emerald-100 text-emerald-800 border-emerald-200",
    Closed: "bg-teal-100 text-teal-800 border-teal-200",
    "Human Review Required": "bg-rose-100 text-rose-800 border-rose-200",
    DISPUTED_REOPENED: "bg-purple-100 text-purple-800 border-purple-200",
    "In Progress": "bg-sky-100 text-sky-800 border-sky-200",
    Submitted: "bg-slate-100 text-slate-700 border-slate-200",
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${styles[status] || "bg-slate-100 text-slate-700 border-slate-200"
        }`}
    >
      {status}
    </span>
  );
}
