import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  Bot,
  CheckCircle2,
  Clock,
  FileAudio,
  FileText,
  History,
  Image as ImageIcon,
  LocateFixed,
  Lock,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  SquarePen,
  Undo2,
  User,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "../api";

const SPEECH_LANGS = [
  { code: "auto", label: "Auto (EN/HI/MR)" },
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "हिंदी" },
  { code: "mr-IN", label: "मराठी" },
];

function normalizeShortLang(code) {
  const raw = String(code || "").trim().toLowerCase();
  if (!raw || raw === "auto") return null;
  if (raw.startsWith("mr") || raw === "marathi") return "mr";
  if (raw.startsWith("hi") || raw === "hindi" || raw === "hinglish") return "hi";
  if (raw.startsWith("en") || raw === "english") return "en";
  return null;
}

function formatDetectedLangLabel(code) {
  const norm = normalizeShortLang(code);
  if (norm === "mr") return "मराठी";
  if (norm === "hi") return "हिंदी";
  if (norm === "en") return "English";
  return "EN/HI/MR";
}

const PIPELINE_STAGE_LABELS = {
  en: {
    runningHeader: "Processing Complaint — Live Pipeline Steps",
    doneHeader: "Submission & AI Processing Completed",
    submittingTitle: "Submitting Complaint & Starting Pipeline...",
    submittingStep1: "Saving grievance, contact & location details",
    submittingStep2: "Initializing photo & security checks",
    submittingStep3: "Queuing Vector RAG, duplicate clustering, SLA & Email/SMS",
    stages: {
      intake_handoff: "Register Ticket & Intake Hand-Off",
      image_forensics: "Photo Evidence & Anti-Spoofing Check",
      rag_retrieval: "Vector RAG Precedent Lookup",
      duplicate_clustering: "Duplicate & Geo Incident Clustering",
      policy_gate: "Policy Gate & Sensitivity Review",
      predictive_sla: "Predictive SLA Risk Forecast",
      action_executor: "Email/SMS Notifications & Work Queue Dispatch",
    },
    statusRunning: "In Progress",
    statusPending: "Queued",
    statusDone: "Done",
  },
  hi: {
    runningHeader: "शिकायत प्रक्रिया जारी है — लाइव चरण",
    doneHeader: "शिकायत सबमिट और AI जांच प्रक्रिया पूर्ण",
    submittingTitle: "शिकायत दर्ज कर प्रक्रिया शुरू की जा रही है...",
    submittingStep1: "शिकायत, संपर्क व स्थान विवरण सहेजा जा रहा है",
    submittingStep2: "फोटो और सुरक्षा जांच प्रारंभ की जा रही है",
    submittingStep3: "RAG मिलान, क्लस्टरिंग, SLA और Email/SMS शुरू हो रहा है",
    stages: {
      intake_handoff: "टिकट पंजीकरण और विवरण जांच",
      image_forensics: "फोटो प्रमाण व सत्यापन जांच",
      rag_retrieval: "पिछले समान मामलों की RAG खोज",
      duplicate_clustering: "डुप्लिकेट और क्षेत्र क्लस्टरिंग",
      policy_gate: "पॉलिसी गेट व गोपनीयता समीक्षा",
      predictive_sla: "SLA समय-सीमा व जोखिम अनुमान",
      action_executor: "Email/SMS सूचना व विभाग आवंटन",
    },
    statusRunning: "जारी है",
    statusPending: "प्रतीक्षारत",
    statusDone: "पूर्ण",
  },
  mr: {
    runningHeader: "तक्रार प्रक्रिया सुरू आहे — थेट टप्पे",
    doneHeader: "तक्रार नोंदणी आणि AI तपासणी प्रक्रिया पूर्ण",
    submittingTitle: "तक्रार नोंदवून प्रक्रिया सुरू केली जात आहे...",
    submittingStep1: "तक्रार, संपर्क आणि पत्ता तपशील जतन केला जात आहे",
    submittingStep2: "फोटो आणि सुरक्षा तपासणी सुरू होत आहे",
    submittingStep3: "RAG शोध, क्लस्टरिंग, SLA आणि Email/SMS सुरू होत आहे",
    stages: {
      intake_handoff: "तक्रार नोंदणी आणि प्राथमिक तपासणी",
      image_forensics: "फोटो पुरावा व पडताळणी तपासणी",
      rag_retrieval: "मागील समान तक्रारींचा RAG शोध",
      duplicate_clustering: "डुप्लिकेट व परिसर गट तपासणी",
      policy_gate: "पॉलिसी गेट व गोपनीयता पडताळणी",
      predictive_sla: "SLA कालमर्यादा व जोखीम अंदाज",
      action_executor: "Email/SMS सूचना व विभाग वाटप",
    },
    statusRunning: "सुरू आहे",
    statusPending: "प्रतीक्षेत",
    statusDone: "पूर्ण",
  },
};

function getPipelineLocale(langCode) {
  const key = normalizeShortLang(langCode) || "en";
  return PIPELINE_STAGE_LABELS[key] || PIPELINE_STAGE_LABELS.en;
}

const PENDING_QUEUE_STORAGE_KEY = "saahayak_pending_submissions";

function getCitizenSessionKey(user) {
  const ident = String(user?.email || user?.id || "anon").trim().toLowerCase() || "anon";
  return `saahayak_citizen_session_${ident}`;
}

function makeClientDraftId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `DRF-${crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  }
  return `DRF-${Date.now().toString(36).toUpperCase().slice(-4)}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function loadCitizenSession(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function compactAttachmentsForStorage(files) {
  if (!Array.isArray(files)) return [];
  return files.map((f) => {
    const sizeOk = (!f?.size || f.size <= 1.2 * 1024 * 1024) && (!f?.base64 || f.base64.length <= 1.6 * 1024 * 1024);
    if (sizeOk) return f;
    return {
      name: f?.name || "attachment",
      type: f?.type || "application/octet-stream",
      size: f?.size || 0,
      recordedViaMic: Boolean(f?.recordedViaMic),
    };
  });
}

function compactTicketChatsForStorage(ticketChats) {
  if (!ticketChats || typeof ticketChats !== "object") return {};
  const cleaned = {};
  Object.entries(ticketChats).forEach(([tid, list]) => {
    if (!Array.isArray(list) || list.length === 0) return;
    cleaned[tid] = list.slice(-40).map(({ audioBase64, audioMimeType, ...rest }) => rest);
  });
  return cleaned;
}

function compactSnapshotForStorage(snapshot) {
  return {
    ...snapshot,
    messages: Array.isArray(snapshot?.messages)
      ? snapshot.messages.map((m) =>
          m?.undoSnapshot
            ? {
                ...m,
                undoSnapshot: {
                  ...m.undoSnapshot,
                  restoreFiles: Array.isArray(m.undoSnapshot.restoreFiles)
                    ? m.undoSnapshot.restoreFiles.map((f) => ({
                        name: f?.name || "attachment",
                        type: f?.type || "application/octet-stream",
                        size: f?.size || 0,
                        recordedViaMic: Boolean(f?.recordedViaMic),
                      }))
                    : [],
                  draftImage: m.undoSnapshot.draftImage
                    ? {
                        name: m.undoSnapshot.draftImage.name,
                        type: m.undoSnapshot.draftImage.type,
                        size: m.undoSnapshot.draftImage.size,
                        verification: m.undoSnapshot.draftImage.verification || null,
                      }
                    : null,
                },
              }
            : m
        )
      : [],
    attachedFiles: Array.isArray(snapshot?.attachedFiles)
      ? snapshot.attachedFiles.map((f) => ({
          name: f?.name || "attachment",
          type: f?.type || "application/octet-stream",
          size: f?.size || 0,
          recordedViaMic: Boolean(f?.recordedViaMic),
        }))
      : [],
    pendingIntakeTurn: snapshot?.pendingIntakeTurn
      ? {
          ...snapshot.pendingIntakeTurn,
          payload: {
            ...(snapshot.pendingIntakeTurn.payload || {}),
            audio_base64: null,
            image_base64: null,
          },
          imageAttachmentMeta: snapshot.pendingIntakeTurn.imageAttachmentMeta
            ? {
                name: snapshot.pendingIntakeTurn.imageAttachmentMeta.name,
                type: snapshot.pendingIntakeTurn.imageAttachmentMeta.type,
                size: snapshot.pendingIntakeTurn.imageAttachmentMeta.size,
              }
            : null,
        }
      : null,
    pendingTicketChatTurn: snapshot?.pendingTicketChatTurn
      ? {
          ...snapshot.pendingTicketChatTurn,
          payload: {
            ...(snapshot.pendingTicketChatTurn.payload || {}),
            audio_base64: null,
            image_base64: null,
          },
        }
      : null,
    ticketChats: compactTicketChatsForStorage(snapshot?.ticketChats),
    draftImage: snapshot?.draftImage
      ? {
          name: snapshot.draftImage.name,
          type: snapshot.draftImage.type,
          size: snapshot.draftImage.size,
          verification: snapshot.draftImage.verification || null,
        }
      : null,
  };
}

function persistCitizenSession(storageKey, snapshot) {
  if (!storageKey) return;
  try {
    localStorage.setItem(storageKey, JSON.stringify(snapshot));
  } catch {
    try {
      localStorage.setItem(storageKey, JSON.stringify(compactSnapshotForStorage(snapshot)));
    } catch {
      // Ignore storage quota errors
    }
  }
}

function buildDraftSyncFingerprint({
  messages,
  draft,
  draftAnswers,
  citizenName,
  citizenContact,
  citizenEmail,
  rawInputForConfirm,
  draftAttachments,
}) {
  return JSON.stringify({
    messages: (messages || []).map((m) => ({ role: m.role, text: m.text })),
    draft: draft || null,
    draftAnswers: draftAnswers || {},
    citizenName: citizenName || "",
    citizenContact: citizenContact || "",
    citizenEmail: citizenEmail || "",
    rawInputForConfirm: rawInputForConfirm || "",
    draftAttachments: draftAttachments || [],
  });
}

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
    try {
      const compact = (items || []).map((item) => ({
        ...item,
        payload: {
          ...(item?.payload || {}),
          image_base64:
            item?.payload?.image_base64 && item.payload.image_base64.length <= 512 * 1024
              ? item.payload.image_base64
              : null,
        },
      }));
      localStorage.setItem(PENDING_QUEUE_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // Ignore storage quota errors
    }
  }
}

function DynamicFieldInput({ field, value, onChange, missingNote }) {
  const inputId = useId();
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
      const trimmed = raw.trim();
      if (/^-?\d+$/.test(trimmed)) {
        onChange(Number.parseInt(trimmed, 10));
      } else {
        onChange(raw);
      }
      return;
    }
    onChange(raw);
  };

  const controlClass = `w-full bg-[#f7f6f1] rounded-xl border px-3 py-1.5 font-mono text-xs text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b] ${
    missingNote ? "border-[#b91c1c]/60" : "border-[#dfe3dc]"
  }`;

  return (
    <div className="flex flex-col justify-between h-full space-y-1">
      <label htmlFor={inputId} className="block font-mono text-[10.5px] leading-snug text-[#647478]">
        {labelText}
        {field.required && <span className="text-[#0d2429] ml-0.5">*</span>}
      </label>
      {ftype === "boolean" ? (
        <select
          id={inputId}
          aria-label={labelText}
          value={strVal}
          onChange={(e) => handleTypedChange(e.target.value)}
          className={controlClass}
        >
          <option value="" className="bg-[#f7f6f1] text-[#0d2429]">
            Select Yes / No...
          </option>
          <option value="true" className="bg-[#f7f6f1] text-[#0d2429]">
            Yes (True)
          </option>
          <option value="false" className="bg-[#f7f6f1] text-[#0d2429]">
            No (False)
          </option>
        </select>
      ) : ftype === "enum" && enumOptions.length > 0 ? (
        <select
          id={inputId}
          aria-label={labelText}
          value={strVal}
          onChange={(e) => handleTypedChange(e.target.value)}
          className={controlClass}
        >
          <option value="" className="bg-[#f7f6f1] text-[#0d2429]">
            Select an option...
          </option>
          {enumOptions.map((opt) => (
            <option key={opt} value={opt} className="bg-[#f7f6f1] text-[#0d2429]">
              {opt}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={inputId}
          aria-label={labelText}
          type={ftype === "integer" ? "number" : "text"}
          value={strVal}
          onChange={(e) => handleTypedChange(e.target.value)}
          placeholder={
            field.help_text ||
            (field.constraint
              ? ftype === "integer"
                ? `Enter a number (${field.constraint.replace("..", " to ")})`
                : `Format: ${field.constraint}`
              : `Enter ${labelText}...`)
          }
          className={controlClass}
        />
      )}
      {missingNote && (
        <div className="font-mono text-[11px] text-[#0d2429]">{missingNote}</div>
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
      badge: "तक्रार सबमिट करण्यापूर्वी पुष्टी",
      title: "तक्रार नोंदवण्यापूर्वी तपशील तपासा व दुरुस्त करा",
      subtitle:
        "खालील कोणताही तपशील बदला किंवा चॅटमध्ये बोलून अद्ययावत करा.",
      langTag: "भाषा",
      confTag: "विश्वासार्हता",
      locked: "स्वयंचलित",
      gpsOn: "GPS सुरू करा",
      gpsOff: "GPS बंद करा",
      gpsRefresh: "GPS ताजे करा",
      gpsLocating: "शोधत आहे...",
      additionalDetails: "अतिरिक्त तपशील",
      additionalDetailsHint: "आता भरा किंवा नंतर याच तक्रारीवर अद्ययावत करा",
      sensitiveTitle: "संवेदनशील व ओळख-गोपनीय तक्रार:",
      sensitiveBody:
        "तुमचे नाव व संपर्क अधिकारी यादीत गुप्त ठेवले जातील आणि ही तक्रार मानवी पुनरावलोकनासाठी पाठवली जाईल.",
      missingTitle: "राहिलेला तपशील (माइकने बोला किंवा खाली भरा):",
      missingTaluka: "नांदेड जिल्ह्यातील कोणता तालुका प्रभावित आहे?",
      missingLocation:
        "कृपया तक्रारीचा पूर्ण पत्ता (रस्ता/गल्ली/कॉलोनी/प्रभाग) भरा.",
      missingLandmark:
        "कृपया जवळची ठळक खूण (उदा. चौक, शाळा, मंदिर, बस स्टँड) भरा.",
      missingCategory:
        "कृपया नेमकी नागरी समस्या चॅट किंवा सारांशामध्ये थोडक्यात स्पष्ट करा.",
      citizenName: "नागरिकाचे नाव",
      phone: "मोबाईल नंबर (SMS अपडेटसाठी)",
      email: "ईमेल पत्ता (ईमेल पुष्टीसाठी)",
      category: "तक्रार प्रकार",
      urgency: "तातडी",
      taluka: "तालुका",
      selectTaluka: "तालुका निवडा...",
      locality: "पूर्ण पत्ता / रस्ता / कॉलनी / प्रभाग",
      localityLocal: "मराठी पत्ता",
      localityPlaceholder: "उदा. गल्ली क्र. ३, वजिराबाद, प्रभाग ४",
      landmark: "जवळची खूण (Landmark)",
      landmarkLocal: "मराठी खूण",
      landmarkPlaceholder: "उदा. शिवाजी चौकाजवळ / झेड.पी. शाळेसमोर",
      summary: "तक्रारीचा मसुदा (सिस्टमसाठी इंग्रजीत)",
      summaryLocal: "मराठी सारांश",
      urgencyLabels: {
        CRITICAL: "अतितातडीचे (CRITICAL)",
        HIGH: "उच्च (HIGH)",
        MEDIUM: "मध्यम (MEDIUM)",
        LOW: "सामान्य (LOW)",
      },
      photoTitle: "फोटो पडताळणी",
      photoVerified: "फोटो जुळतो",
      photoRecommended: "शिफारस केलेले",
      photoOptional: "ऐच्छिक",
      reverify: "पुन्हा तपासा",
      uploadPhoto: "खरा फोटो अपलोड करा",
      replacePhoto: "फोटो बदला",
      photoHintPrefix: "शिफारस केलेला फोटो पुरावा:",
      photoAdvisoryNote:
        "फोटो तपासणी केवळ मार्गदर्शनासाठी आहे — फोटो नसल्यासही तक्रार कधीही नाकारली जात नाही.",
      photoChecking: "फोटो तपासला जात आहे...",
      photoMatchLabel: "AI मत: फोटो समस्येशी जुळतो",
      photoMismatchLabel:
        "AI मत: अनिश्चित (अधिकारी पुनरावलोकनासाठी पाठवले जाईल)",
      cancel: "रद्द करा",
      submit: "तक्रार निश्चित करून सबमिट करा",
      submitting: "तक्रार पाठवली जात आहे...",
    };
  }

  if (key === "hi") {
    return {
      key: "hi",
      badge: "शिकायत दर्ज करने से पहले पुष्टि",
      title: "टिकट बनाने से पहले विवरण जांचें और संपादित करें",
      subtitle:
        "नीचे कोई भी विवरण बदलें या चैट में बोलकर जोड़ें।",
      langTag: "भाषा",
      confTag: "सटीकता",
      locked: "स्वतः निर्धारित",
      gpsOn: "GPS चालू करें",
      gpsOff: "GPS बंद करें",
      gpsRefresh: "GPS रीफ़्रेश करें",
      gpsLocating: "खोज रहा है...",
      additionalDetails: "अतिरिक्त विवरण",
      additionalDetailsHint: "अभी भरें या बाद में इसी शिकायत पर अपडेट करें",
      sensitiveTitle: "संवेदनशील व गोपनीय श्रेणी:",
      sensitiveBody:
        "आपका नाम और संपर्क अधिकारी सूची में गोपनीय रखा जाएगा और शिकायत मानवीय समीक्षा के लिए भेजी जाएगी।",
      missingTitle: "शेष विवरण (माइक से बोलें या नीचे भरें):",
      missingTaluka: "नांदेड़ जिले का कौन सा तालुका प्रभावित है?",
      missingLocation:
        "कृपया शिकायत का पूरा पता (गली/सड़क/कॉलोनी/वार्ड) दर्ज करें।",
      missingLandmark:
        "कृपया पास का प्रमुख लैंडमार्क (चौक, स्कूल, मंदिर) दर्ज करें।",
      missingCategory:
        "शिकायत किस बारे में है, इसे चैट या सारांश में थोड़ा और स्पष्ट करें।",
      citizenName: "नागरिक का नाम",
      phone: "मोबाइल नंबर (SMS अपडेट के लिए)",
      email: "ईमेल पता (ईमेल पुष्टि के लिए)",
      category: "शिकायत श्रेणी",
      urgency: "तात्कालिकता",
      taluka: "तालुका",
      selectTaluka: "तालुका चुनें...",
      locality: "पूरा पता / गली / कॉलोनी / वार्ड",
      localityLocal: "हिंदी पता",
      localityPlaceholder: "उदा. गली नं. 3, वज़ीराबाद, वार्ड 4",
      landmark: "नज़दीकी लैंडमार्क",
      landmarkLocal: "हिंदी लैंडमार्क",
      landmarkPlaceholder: "उदा. शिवाजी चौक के पास / ज़ेड.पी. स्कूल के सामने",
      summary: "शिकायत सारांश (सिस्टम रूटिंग हेतु अंग्रेज़ी में)",
      summaryLocal: "हिंदी सारांश",
      urgencyLabels: {
        CRITICAL: "अति-गंभीर (CRITICAL)",
        HIGH: "उच्च (HIGH)",
        MEDIUM: "मध्यम (MEDIUM)",
        LOW: "सामान्य (LOW)",
      },
      photoTitle: "फोटो सत्यापन",
      photoVerified: "फोटो मेल खाता है",
      photoRecommended: "अनुशंसित",
      photoOptional: "वैकल्पिक",
      reverify: "पुनः जांचें",
      uploadPhoto: "असली फोटो अपलोड करें",
      replacePhoto: "फोटो बदलें",
      photoHintPrefix: "अनुशंसित फोटो प्रमाण:",
      photoAdvisoryNote:
        "फोटो जांच केवल सुझाव के लिए है — फोटो न होने पर भी शिकायत कभी अस्वीकार नहीं होती।",
      photoChecking: "फोटो की जांच हो रही है...",
      photoMatchLabel: "AI सुझाव: फोटो मेल खाता है",
      photoMismatchLabel:
        "AI सुझाव: अनिश्चित (अधिकारी समीक्षा के लिए भेजा जाएगा)",
      cancel: "रद्द करें",
      submit: "शिकायत पुष्टि कर सबमिट करें",
      submitting: "शिकायत भेजी जा रही है...",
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
    locked: "Locked",
    gpsOn: "Turn On GPS",
    gpsOff: "Turn Off GPS",
    gpsRefresh: "Refresh GPS",
    gpsLocating: "Locating...",
    additionalDetails: "Additional Details",
    additionalDetailsHint: "Fill now or update later on your complaint",
    sensitiveTitle: "Sensitive / Identity-Protected Category Detected:",
    sensitiveBody:
      "Your name and contact will be masked in the officer queue, and this complaint requires human officer review.",
    missingTitle: "Details Still Missing (Speak via Mic or Enter Manually Below):",
    missingTaluka:
      "Which taluka in Nanded district is affected (select below or speak it in chat)?",
    missingLocation:
      "Please enter the full address (house/street/lane, colony, or ward) below or speak it in chat.",
    missingLandmark:
      "Please enter the nearest landmark (e.g., near chowk, school, temple, hospital) below or speak it in chat.",
    missingCategory:
      "Clarify the specific civic issue in chat or Summary so the system can classify it.",
    citizenName: "Citizen Name",
    phone: "Phone Number (for SMS updates)",
    email: "Email Address (for Email confirmation)",
    category: "Category",
    urgency: "Urgency",
    taluka: "Taluka",
    selectTaluka: "Select Taluka...",
    locality: "Full Address / Street / Colony / Ward",
    localityLocal: "",
    localityPlaceholder: "e.g., House/Plot, Street/Gali, Colony, Ward",
    landmark: "Nearest Landmark",
    landmarkLocal: "",
    landmarkPlaceholder: "e.g., Near Shivaji Chowk, Opp. ZP School",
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
  const sessionStorageKey = getCitizenSessionKey(user);
  const initialSessionRef = useRef(undefined);
  if (initialSessionRef.current === undefined) {
    initialSessionRef.current = loadCitizenSession(sessionStorageKey);
  }
  const initialSaved = initialSessionRef.current;

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarSearchOpen, setSidebarSearchOpen] = useState(false);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [ticketSearch, setTicketSearch] = useState("");

  const [messages, setMessages] = useState(() =>
    !initialSaved?.explicitNewChat && Array.isArray(initialSaved?.messages)
      ? initialSaved.messages
      : []
  );
  const [inputText, setInputText] = useState(() =>
    !initialSaved?.explicitNewChat && typeof initialSaved?.inputText === "string"
      ? initialSaved.inputText
      : ""
  );
  const [speechLangManual, setSpeechLangManual] = useState(() =>
    Boolean(initialSaved?.speechLangManual)
  );
  const [speechLang, setSpeechLang] = useState(() =>
    initialSaved?.speechLangManual && initialSaved?.speechLang
      ? initialSaved.speechLang
      : "auto"
  );
  const [detectedLang, setDetectedLang] = useState(() =>
    normalizeShortLang(
      initialSaved?.detectedLang || initialSaved?.draft?.language
    )
  );
  const [listening, setListening] = useState(false);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(() =>
    typeof initialSaved?.voiceReplyEnabled === "boolean"
      ? initialSaved.voiceReplyEnabled
      : true
  );
  const [speakingIdx, setSpeakingIdx] = useState(null);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Attachments & media refs
  const [attachedFiles, setAttachedFiles] = useState(() =>
    !initialSaved?.explicitNewChat && Array.isArray(initialSaved?.attachedFiles)
      ? initialSaved.attachedFiles
      : []
  ); // [{ name, type, size, base64? }]
  const fileInputRef = useRef(null);
  const composerTextareaRef = useRef(null);

  useEffect(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [inputText, selectedTicket?.ticket_id]);
  const intakeAbortRef = useRef(null);
  const cancelledTurnIdsRef = useRef(new Set());
  const recognitionRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const audioStreamRef = useRef(null);
  const audioPlayerRef = useRef(null);
  const cancelRecordingRef = useRef(false);
  const sendAfterRecordingRef = useRef(null);
  const speechTranscriptRef = useRef("");
  const [recordingSeconds, setRecordingSeconds] = useState(0);

  // Editable Pre-Submission Confirmation Draft
  const [draft, setDraft] = useState(() =>
    !initialSaved?.explicitNewChat && initialSaved?.draft?.category_id
      ? initialSaved.draft
      : null
  );
  const [draftAnswers, setDraftAnswers] = useState(() =>
    !initialSaved?.explicitNewChat &&
    initialSaved?.draftAnswers &&
    typeof initialSaved.draftAnswers === "object"
      ? initialSaved.draftAnswers
      : {}
  );
  const [activeDraftId, setActiveDraftId] = useState(() =>
    !initialSaved?.explicitNewChat ? initialSaved?.activeDraftId || null : null
  );
  const [savedDrafts, setSavedDrafts] = useState([]);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftNotice, setDraftNotice] = useState("");
  const [citizenName, setCitizenName] = useState(
    () => (!initialSaved?.explicitNewChat && initialSaved?.citizenName) || user?.name || ""
  );
  const [citizenContact, setCitizenContact] = useState(
    () => (!initialSaved?.explicitNewChat && initialSaved?.citizenContact) || user?.contact || ""
  );
  const [citizenEmail, setCitizenEmail] = useState(
    () => (!initialSaved?.explicitNewChat && initialSaved?.citizenEmail) || user?.email || ""
  );
  const [rawInputForConfirm, setRawInputForConfirm] = useState(() =>
    !initialSaved?.explicitNewChat && typeof initialSaved?.rawInputForConfirm === "string"
      ? initialSaved.rawInputForConfirm
      : ""
  );
  const [draftAttachments, setDraftAttachments] = useState(() =>
    !initialSaved?.explicitNewChat && Array.isArray(initialSaved?.draftAttachments)
      ? initialSaved.draftAttachments
      : []
  );
  const [draftImage, setDraftImage] = useState(() =>
    !initialSaved?.explicitNewChat && initialSaved?.draftImage ? initialSaved.draftImage : null
  ); // { name, type, size, base64, dataUrl, verification, verifying }
  const [lastSubmittedResult, setLastSubmittedResult] = useState(null);
  const [submissionProgress, setSubmissionProgress] = useState(null);
  const [sessionTicketIds, setSessionTicketIds] = useState([]);
  const draftImageInputRef = useRef(null);

  const explicitNewChatRef = useRef(Boolean(initialSaved?.explicitNewChat));
  const pendingSelectedTicketIdRef = useRef(initialSaved?.selectedTicketId || null);
  const hydratedKeyRef = useRef(sessionStorageKey);
  const hasLocalDraftStateRef = useRef(
    Boolean(
      !initialSaved?.explicitNewChat &&
        ((Array.isArray(initialSaved?.messages) && initialSaved.messages.length > 0) ||
          initialSaved?.draft?.category_id ||
          initialSaved?.inputText?.trim() ||
          (Array.isArray(initialSaved?.attachedFiles) && initialSaved.attachedFiles.length > 0) ||
          initialSaved?.pendingIntakeTurn ||
          initialSaved?.selectedTicketId)
    )
  );
  const lastSyncedFingerprintRef = useRef(
    hasLocalDraftStateRef.current
      ? buildDraftSyncFingerprint({
          messages: initialSaved?.messages || [],
          draft: initialSaved?.draft?.category_id ? initialSaved.draft : null,
          draftAnswers: initialSaved?.draftAnswers || {},
          citizenName: initialSaved?.citizenName || user?.name || "",
          citizenContact: initialSaved?.citizenContact || user?.contact || "",
          citizenEmail: initialSaved?.citizenEmail || user?.email || "",
          rawInputForConfirm: initialSaved?.rawInputForConfirm || "",
          draftAttachments: initialSaved?.draftAttachments || [],
        })
      : ""
  );

  // Offline resilience & real network drop recovery
  const offlineSimulated = false;
  const [pendingIntakeTurn, setPendingIntakeTurn] = useState(() =>
    !initialSaved?.explicitNewChat && initialSaved?.pendingIntakeTurn
      ? initialSaved.pendingIntakeTurn
      : null
  );
  const [ticketChats, setTicketChats] = useState(() =>
    initialSaved?.ticketChats && typeof initialSaved.ticketChats === "object"
      ? initialSaved.ticketChats
      : {}
  );
  const [loadingTicketChat, setLoadingTicketChat] = useState(false);
  const [pendingTicketChatTurn, setPendingTicketChatTurn] = useState(() =>
    initialSaved?.pendingTicketChatTurn || null
  );
  const [pendingQueue, setPendingQueue] = useState(() => loadPendingQueue());
  const [retryingQueue, setRetryingQueue] = useState(false);
  const [offlineNotice, setOfflineNotice] = useState("");
  const resumingTurnIdRef = useRef(null);
  const resumingTicketTurnIdRef = useRef(null);
  const selectedTicketRef = useRef(selectedTicket);
  selectedTicketRef.current = selectedTicket;
  const ticketChatsRef = useRef(ticketChats);
  ticketChatsRef.current = ticketChats;
  const latestSessionSnapshotRef = useRef(null);
  const latestDraftSyncPayloadRef = useRef(null);

  // Dispute UI state
  const [disputeTicketId, setDisputeTicketId] = useState(null);
  const [disputeReason, setDisputeReason] = useState("");
  const [disputing, setDisputing] = useState(false);
  const [confirmingResolution, setConfirmingResolution] = useState(false);

  // Device GPS ON/OFF toggle & capture state (GPS only runs when explicitly turned ON)
  const EMPTY_DEVICE_LOCATION = {
    status: "idle", // "idle" | "locating" | "ready" | "denied" | "unavailable"
    lat: null,
    lon: null,
    accuracy_m: null,
    address: "",
    landmark: "",
    taluka: "",
    display_name: "",
    source: "",
  };
  const [gpsAutoEnabled, setGpsAutoEnabled] = useState(false);
  const gpsAutoEnabledRef = useRef(gpsAutoEnabled);
  gpsAutoEnabledRef.current = gpsAutoEnabled;
  const [deviceLocation, setDeviceLocation] = useState(EMPTY_DEVICE_LOCATION);
  const deviceLocationRef = useRef(deviceLocation);
  deviceLocationRef.current = deviceLocation;

  const captureDeviceLocation = useCallback(
    async ({ timeoutMs = 4500 } = {}) => {
      if (!gpsAutoEnabledRef.current) {
        return null;
      }
      if (typeof navigator === "undefined" || !navigator.geolocation) {
        const nextUnavailable = {
          ...deviceLocationRef.current,
          status: "unavailable",
        };
        setDeviceLocation(nextUnavailable);
        deviceLocationRef.current = nextUnavailable;
        return null;
      }

      setDeviceLocation((prev) => ({ ...prev, status: "locating", errorMessage: "" }));
      const requestPosition = (opts) =>
        new Promise((resolvePos, rejectPos) => {
          navigator.geolocation.getCurrentPosition(resolvePos, rejectPos, opts);
        });

      let pos = null;
      try {
        pos = await requestPosition({
          enableHighAccuracy: true,
          timeout: timeoutMs,
          maximumAge: 60000,
        });
      } catch (geoErr) {
        if (!gpsAutoEnabledRef.current) return null;
        if (geoErr?.code === 1) {
          const nextDenied = {
            ...deviceLocationRef.current,
            status: "denied",
            errorMessage: geoErr?.message || "Permission denied",
          };
          setDeviceLocation(nextDenied);
          deviceLocationRef.current = nextDenied;
          return null;
        }
        // Fallback to standard Wi-Fi/network browser positioning when high-accuracy times out or is unavailable on desktop/laptop
        try {
          pos = await requestPosition({
            enableHighAccuracy: false,
            timeout: Math.max(timeoutMs, 8000),
            maximumAge: 300000,
          });
        } catch (fallbackErr) {
          if (!gpsAutoEnabledRef.current) return null;
          const nextErr = {
            ...deviceLocationRef.current,
            status: fallbackErr?.code === 1 ? "denied" : "error",
            errorMessage:
              fallbackErr?.message || geoErr?.message || "Location unavailable",
          };
          setDeviceLocation(nextErr);
          deviceLocationRef.current = nextErr;
          return null;
        }
      }

      if (!gpsAutoEnabledRef.current) {
        return null;
      }
      const lat = pos?.coords?.latitude;
      const lon = pos?.coords?.longitude;
      const accuracy_m = pos?.coords?.accuracy ?? null;
      if (typeof lat !== "number" || typeof lon !== "number") {
        return null;
      }
      let geo = {
        has_gps: true,
        lat,
        lon,
        accuracy_m,
        address: `Current GPS Spot (${lat.toFixed(4)}, ${lon.toFixed(4)})`,
        landmark: `GPS Pin (${lat.toFixed(4)}, ${lon.toFixed(4)})`,
        taluka: "",
        display_name: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
        source: "browser-coords",
      };
      try {
        const res = await api.reverseGeocode(lat, lon, accuracy_m);
        if (res && res.has_gps) {
          geo = { ...geo, ...res };
        }
      } catch {
        // Keep raw GPS coordinates if backend/network is temporarily unavailable
      }
      if (!gpsAutoEnabledRef.current) {
        return null;
      }
      const nextReady = {
        status: "ready",
        lat: geo.lat ?? lat,
        lon: geo.lon ?? lon,
        accuracy_m: geo.accuracy_m ?? accuracy_m,
        address: geo.address || "",
        landmark: geo.landmark || "",
        taluka: geo.taluka || "",
        display_name: geo.display_name || geo.address || "",
        source: geo.source || "gps",
        errorMessage: "",
      };
      setDeviceLocation(nextReady);
      deviceLocationRef.current = nextReady;
      setDraft((prev) => {
        if (!prev) return prev;
        const next = { ...prev };
        let changed = false;
        if (!String(next.taluka || "").trim() && nextReady.taluka) {
          next.taluka = nextReady.taluka;
          changed = true;
        }
        if (!String(next.location || "").trim() && nextReady.address) {
          next.location = nextReady.address;
          changed = true;
        }
        if (!String(next.landmark || "").trim() && nextReady.landmark) {
          next.landmark = nextReady.landmark;
          changed = true;
        }
        return changed ? { ...next, gps_detected: true } : prev;
      });
      return nextReady;
    },
    []
  );

  const handleToggleGps = useCallback(() => {
    if (gpsAutoEnabledRef.current) {
      gpsAutoEnabledRef.current = false;
      setGpsAutoEnabled(false);
      const resetLoc = {
        status: "idle",
        lat: null,
        lon: null,
        accuracy_m: null,
        address: "",
        landmark: "",
        taluka: "",
        display_name: "",
        source: "",
        errorMessage: "",
      };
      setDeviceLocation(resetLoc);
      deviceLocationRef.current = resetLoc;
      setDraft((prev) => (prev?.gps_detected ? { ...prev, gps_detected: false } : prev));
      return;
    }
    gpsAutoEnabledRef.current = true;
    setGpsAutoEnabled(true);
    captureDeviceLocation({ timeoutMs: 6000 });
  }, [captureDeviceLocation]);

  const loadSavedDrafts = useCallback(async () => {
    try {
      const res = await api.listDrafts(user?.email || "");
      const list = res?.drafts || [];
      setSavedDrafts(list);
      return list;
    } catch {
      return [];
    }
  }, [user?.email]);

  useEffect(() => {
    if (user?.name) setCitizenName((prev) => prev || user.name);
    if (user?.contact) setCitizenContact((prev) => prev || user.contact);
    if (user?.email) setCitizenEmail((prev) => prev || user.email);
  }, [user?.name, user?.contact, user?.email]);

  // Re-hydrate if user account changes on the same mounted page
  useEffect(() => {
    if (hydratedKeyRef.current === sessionStorageKey) return;
    hydratedKeyRef.current = sessionStorageKey;
    const saved = loadCitizenSession(sessionStorageKey);
    explicitNewChatRef.current = Boolean(saved?.explicitNewChat);
    pendingSelectedTicketIdRef.current = saved?.selectedTicketId || null;
    if (saved && !saved.explicitNewChat) {
      const restoredMsgs = Array.isArray(saved.messages) ? saved.messages : [];
      const restoredDraft = saved.draft?.category_id ? saved.draft : null;
      const restoredAnswers =
        saved.draftAnswers && typeof saved.draftAnswers === "object" ? saved.draftAnswers : {};
      setMessages(restoredMsgs);
      setDraft(restoredDraft);
      setDraftAnswers(restoredAnswers);
      setActiveDraftId(saved.activeDraftId || null);
      setInputText(typeof saved.inputText === "string" ? saved.inputText : "");
      setRawInputForConfirm(typeof saved.rawInputForConfirm === "string" ? saved.rawInputForConfirm : "");
      setDraftAttachments(Array.isArray(saved.draftAttachments) ? saved.draftAttachments : []);
      setDraftImage(saved.draftImage || null);
      setAttachedFiles(Array.isArray(saved.attachedFiles) ? saved.attachedFiles : []);
      setPendingIntakeTurn(saved.pendingIntakeTurn || null);
      setTicketChats(
        saved.ticketChats && typeof saved.ticketChats === "object" ? saved.ticketChats : {}
      );
      setPendingTicketChatTurn(saved.pendingTicketChatTurn || null);
      setCitizenName(saved.citizenName || user?.name || "");
      setCitizenContact(saved.citizenContact || user?.contact || "");
      setCitizenEmail(saved.citizenEmail || user?.email || "");
      hasLocalDraftStateRef.current = Boolean(
        restoredMsgs.length > 0 ||
          restoredDraft ||
          saved.inputText?.trim() ||
          (Array.isArray(saved.attachedFiles) && saved.attachedFiles.length > 0) ||
          saved.pendingIntakeTurn ||
          saved.selectedTicketId
      );
      lastSyncedFingerprintRef.current = buildDraftSyncFingerprint({
        messages: restoredMsgs,
        draft: restoredDraft,
        draftAnswers: restoredAnswers,
        citizenName: saved.citizenName || user?.name || "",
        citizenContact: saved.citizenContact || user?.contact || "",
        citizenEmail: saved.citizenEmail || user?.email || "",
        rawInputForConfirm: saved.rawInputForConfirm || "",
        draftAttachments: saved.draftAttachments || [],
      });
    } else {
      hasLocalDraftStateRef.current = false;
      lastSyncedFingerprintRef.current = "";
      setSelectedTicket(null);
      setMessages([]);
      setDraft(null);
      setDraftAnswers({});
      setActiveDraftId(null);
      setInputText("");
      setRawInputForConfirm("");
      setDraftAttachments([]);
      setDraftImage(null);
      setAttachedFiles([]);
      setPendingIntakeTurn(null);
      setTicketChats(
        saved?.ticketChats && typeof saved.ticketChats === "object" ? saved.ticketChats : {}
      );
      setPendingTicketChatTurn(saved?.pendingTicketChatTurn || null);
    }
  }, [sessionStorageKey, user?.name, user?.contact, user?.email]);

  useEffect(() => {
    let active = true;
    loadSavedDrafts().then((list) => {
      if (!active || list.length === 0) return;
      if (
        !hasLocalDraftStateRef.current &&
        !explicitNewChatRef.current &&
        !pendingSelectedTicketIdRef.current
      ) {
        const latest = list[0];
        const dObj = latest.draft && typeof latest.draft === "object" ? latest.draft : {};
        const restoredDraft = dObj.category_id ? dObj : null;
        const restoredMsgs = Array.isArray(latest.messages) ? latest.messages : [];
        if (restoredMsgs.length > 0 || restoredDraft) {
          setActiveDraftId(latest.draft_id);
          setMessages(restoredMsgs);
          setDraft(restoredDraft);
          setDraftAnswers(latest.answers && typeof latest.answers === "object" ? latest.answers : {});
          if (dObj.citizen_name) setCitizenName(dObj.citizen_name);
          if (dObj.citizen_contact) setCitizenContact(dObj.citizen_contact);
          if (dObj.citizen_email) setCitizenEmail(dObj.citizen_email);
          if (dObj.raw_input) setRawInputForConfirm(dObj.raw_input);
          setDraftAttachments(Array.isArray(latest.attachments_meta) ? latest.attachments_meta : []);
          lastSyncedFingerprintRef.current = buildDraftSyncFingerprint({
            messages: restoredMsgs,
            draft: restoredDraft,
            draftAnswers: latest.answers || {},
            citizenName: dObj.citizen_name || user?.name || "",
            citizenContact: dObj.citizen_contact || user?.contact || "",
            citizenEmail: dObj.citizen_email || user?.email || "",
            rawInputForConfirm: dObj.raw_input || "",
            draftAttachments: latest.attachments_meta || [],
          });
          setDraftNotice(`Resumed unfinished grievance ${latest.draft_id}.`);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [loadSavedDrafts, user?.name, user?.contact, user?.email]);

  const loadTicketChat = useCallback(async (ticketId) => {
    if (!ticketId) return;
    try {
      const res = await api.ticketChatHistory(ticketId);
      const serverMsgs = Array.isArray(res?.messages) ? res.messages : [];
      if (serverMsgs.length === 0) return;
      setTicketChats((prev) => {
        const current = Array.isArray(prev[ticketId]) ? prev[ticketId] : [];
        const unsentLocal = current.filter((m) => m.pendingOffline);
        const merged = [...serverMsgs];
        unsentLocal.forEach((loc) => {
          if (!merged.some((sm) => sm.role === loc.role && sm.text === loc.text)) {
            merged.push(loc);
          }
        });
        return { ...prev, [ticketId]: merged };
      });
    } catch {
      // Preserve existing local ticket chat history if offline
    }
  }, []);

  const selectComplaintFromHistory = useCallback(
    (ticket) => {
      if (!ticket?.ticket_id) return;
      explicitNewChatRef.current = false;
      pendingSelectedTicketIdRef.current = null;
      setLastSubmittedResult(null);
      setError("");
      setSelectedTicket(ticket);
      loadTicketChat(ticket.ticket_id);
    },
    [loadTicketChat]
  );

  useEffect(() => {
    if (pendingSelectedTicketIdRef.current && grievances.length > 0 && !selectedTicket) {
      const matched = grievances.find(
        (g) => g.ticket_id === pendingSelectedTicketIdRef.current
      );
      if (matched) {
        setSelectedTicket(matched);
        loadTicketChat(matched.ticket_id);
      }
      pendingSelectedTicketIdRef.current = null;
    }
  }, [grievances, selectedTicket, loadTicketChat]);

  // Persist unfinished chat & draft immediately to localStorage on every change
  useEffect(() => {
    if (hydratedKeyRef.current !== sessionStorageKey) return;
    if (lastSubmittedResult) return;

    const cleanMessages = messages.map(({ audioBase64, audioMimeType, ...rest }) => rest);
    const persistableAttached = compactAttachmentsForStorage(attachedFiles);
    const hasOngoing = Boolean(
      cleanMessages.length > 0 ||
        (draft && draft.category_id) ||
        inputText.trim() ||
        persistableAttached.length > 0 ||
        pendingIntakeTurn ||
        selectedTicket?.ticket_id
    );
    const persistableImg =
      draftImage && (!draftImage.size || draftImage.size <= 1.5 * 1024 * 1024)
        ? draftImage
        : draftImage
          ? {
              name: draftImage.name,
              type: draftImage.type,
              size: draftImage.size,
              verification: draftImage.verification || null,
            }
          : null;

    const cleanTicketChats = compactTicketChatsForStorage(ticketChats);

    const nextSnapshot = {
      explicitNewChat: !hasOngoing && explicitNewChatRef.current,
      selectedTicketId: selectedTicket?.ticket_id || null,
      messages: cleanMessages,
      draft: draft && draft.category_id ? draft : null,
      draftAnswers,
      activeDraftId,
      inputText,
      attachedFiles: persistableAttached,
      pendingIntakeTurn,
      ticketChats: cleanTicketChats,
      pendingTicketChatTurn,
      offlineSimulated,
      citizenName,
      citizenContact,
      citizenEmail,
      rawInputForConfirm,
      draftAttachments,
      draftImage: persistableImg,
      speechLang,
      speechLangManual,
      detectedLang,
      voiceReplyEnabled,
    };
    latestSessionSnapshotRef.current = nextSnapshot;
    persistCitizenSession(sessionStorageKey, nextSnapshot);
  }, [
    sessionStorageKey,
    lastSubmittedResult,
    selectedTicket?.ticket_id,
    messages,
    draft,
    draftAnswers,
    activeDraftId,
    inputText,
    attachedFiles,
    pendingIntakeTurn,
    ticketChats,
    pendingTicketChatTurn,
    offlineSimulated,
    citizenName,
    citizenContact,
    citizenEmail,
    rawInputForConfirm,
    draftAttachments,
    draftImage,
    speechLang,
    speechLangManual,
    detectedLang,
    voiceReplyEnabled,
  ]);

  // Extension 05: Auto-sync ongoing unfinished chat & draft to backend /api/drafts (debounced, single ID)
  useEffect(() => {
    if (hydratedKeyRef.current !== sessionStorageKey) return;
    if (offlineSimulated || lastSubmittedResult || selectedTicket) {
      latestDraftSyncPayloadRef.current = null;
      return;
    }
    if (messages.length === 0 && !(draft && draft.category_id)) {
      latestDraftSyncPayloadRef.current = null;
      return;
    }

    const fp = buildDraftSyncFingerprint({
      messages,
      draft: draft && draft.category_id ? draft : null,
      draftAnswers,
      citizenName,
      citizenContact,
      citizenEmail,
      rawInputForConfirm,
      draftAttachments,
    });
    if (fp === lastSyncedFingerprintRef.current) {
      latestDraftSyncPayloadRef.current = null;
      return;
    }

    const targetDraftId = activeDraftId || makeClientDraftId();
    if (!activeDraftId) {
      setActiveDraftId(targetDraftId);
    }

    const syncPayload = {
      draft_id: targetDraftId,
      user_email: user?.email || citizenEmail || "",
      messages: messages.map((m) => ({ role: m.role, text: m.text })),
      draft: {
        ...(draft && typeof draft === "object" ? draft : {}),
        citizen_name: citizenName,
        citizen_contact: citizenContact,
        citizen_email: citizenEmail,
        raw_input: rawInputForConfirm,
      },
      answers: draftAnswers,
      attachments_meta: draftAttachments,
    };
    latestDraftSyncPayloadRef.current = { fp, payload: syncPayload };

    const timer = setTimeout(async () => {
      try {
        await api.saveDraft(syncPayload);
        lastSyncedFingerprintRef.current = fp;
        latestDraftSyncPayloadRef.current = null;
        await loadSavedDrafts();
      } catch {
        // Keep localStorage copy safe if offline
      }
    }, 500);

    return () => clearTimeout(timer);
  }, [
    sessionStorageKey,
    offlineSimulated,
    lastSubmittedResult,
    selectedTicket,
    messages,
    draft,
    draftAnswers,
    activeDraftId,
    citizenName,
    citizenContact,
    citizenEmail,
    rawInputForConfirm,
    draftAttachments,
    user?.email,
    loadSavedDrafts,
  ]);

  // Flush local session & keepalive draft sync if user refreshes or closes tab immediately
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (latestSessionSnapshotRef.current) {
        persistCitizenSession(sessionStorageKey, latestSessionSnapshotRef.current);
      }
      const pendingSync = latestDraftSyncPayloadRef.current;
      if (
        pendingSync?.payload &&
        !offlineSimulated &&
        (typeof navigator === "undefined" || navigator.onLine !== false)
      ) {
        api.saveDraft(pendingSync.payload, { keepalive: true }).catch(() => {});
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handleBeforeUnload);
    };
  }, [sessionStorageKey, offlineSimulated]);

  useEffect(() => {
    if (!selectedTicket?.ticket_id) return;
    const fresh = grievances.find((g) => g.ticket_id === selectedTicket.ticket_id);
    if (fresh) {
      setSelectedTicket(fresh);
      loadTicketChat(fresh.ticket_id);
    }
  }, [grievances, selectedTicket?.ticket_id, loadTicketChat]);

  useEffect(() => {
    const tid = lastSubmittedResult?.ticket?.ticket_id;
    if (!tid) return;
    loadTicketChat(tid);
    const fresh = grievances.find((g) => g.ticket_id === tid);
    if (!fresh) return;
    setLastSubmittedResult((prev) => {
      if (!prev || prev.ticket?.ticket_id !== tid) return prev;
      const cur = prev.ticket || {};
      const changed =
        fresh.incident_id !== cur.incident_id ||
        fresh.status !== cur.status ||
        fresh.policy_gate_reason !== cur.policy_gate_reason ||
        fresh.sla_deadline !== cur.sla_deadline ||
        fresh.chat_update_count !== cur.chat_update_count ||
        (fresh.tasks?.length || 0) !== (cur.tasks?.length || 0);
      if (!changed) return prev;
      return {
        ...prev,
        background_processing: prev.background_processing && !fresh.incident_id,
        ticket: {
          ...cur,
          ...fresh,
          citizen_name: cur.citizen_name || fresh.citizen_name,
          citizen_contact: cur.citizen_contact || fresh.citizen_contact,
          location: cur.location || fresh.location,
        },
      };
    });
  }, [grievances, lastSubmittedResult?.ticket?.ticket_id, loadTicketChat]);

  useEffect(() => {
    const tid = lastSubmittedResult?.ticket?.ticket_id;
    if (!tid) {
      setSubmissionProgress(null);
      return undefined;
    }
    if (!lastSubmittedResult?.background_processing) {
      return undefined;
    }
    let cancelled = false;
    let timerId = null;
    let attempts = 0;

    const pollProgress = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const prog = await api.ticketProgress(tid);
        if (cancelled || !prog) return;
        setSubmissionProgress(prog);
        if (prog.done || attempts >= 45) {
          setLastSubmittedResult((prev) =>
            prev && prev.ticket?.ticket_id === tid
              ? { ...prev, background_processing: false }
              : prev
          );
          await Promise.all([onDataChanged(), loadTicketChat(tid)]).catch(() => {});
          return;
        }
      } catch {
        if (attempts >= 45) return;
      }
      if (!cancelled) {
        timerId = setTimeout(pollProgress, 650);
      }
    };

    pollProgress();
    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [lastSubmittedResult?.ticket?.ticket_id, lastSubmittedResult?.background_processing, loadTicketChat, onDataChanged]);

  useEffect(() => {
    const tid = selectedTicket?.ticket_id || lastSubmittedResult?.ticket?.ticket_id;
    if (!tid) return undefined;
    const syncSelected = () => {
      loadTicketChat(tid);
      onDataChanged?.();
    };
    const onFocus = () => syncSelected();
    window.addEventListener("focus", onFocus);
    const poll = setInterval(() => loadTicketChat(tid), 15000);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(poll);
    };
  }, [selectedTicket?.ticket_id, lastSubmittedResult?.ticket?.ticket_id, loadTicketChat, onDataChanged]);

  useEffect(() => {
    persistPendingQueue(pendingQueue);
  }, [pendingQueue]);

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

  const handleCancelSpeech = useCallback(() => {
    cancelRecordingRef.current = true;
    sendAfterRecordingRef.current = null;
    speechTranscriptRef.current = "";
    audioChunksRef.current = [];

    if (mediaRecorderRef.current) {
      try {
        if (mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // ignore stop errors
      }
      mediaRecorderRef.current = null;
    }

    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((t) => t.stop());
      audioStreamRef.current = null;
    }

    if (recognitionRef.current) {
      try {
        if (typeof recognitionRef.current.abort === "function") {
          recognitionRef.current.abort();
        } else {
          recognitionRef.current.stop();
        }
      } catch {
        // ignore abort errors
      }
      recognitionRef.current = null;
    }

    setListening(false);
    setRecordingSeconds(0);
  }, []);

  const startNewChat = () => {
    handleCancelSpeech();
    explicitNewChatRef.current = true;
    hasLocalDraftStateRef.current = false;
    pendingSelectedTicketIdRef.current = null;
    lastSyncedFingerprintRef.current = "";
    setSelectedTicket(null);
    setMessages([]);
    setInputText("");
    setDraft(null);
    setDraftAnswers({});
    setActiveDraftId(null);
    setRawInputForConfirm("");
    setDraftNotice("");
    setOfflineNotice("");
    setLastSubmittedResult(null);
    setAttachedFiles([]);
    setDraftAttachments([]);
    setDraftImage(null);
    setPendingIntakeTurn(null);
    if (!speechLangManual) {
      setDetectedLang(null);
    }
    setError("");
    persistCitizenSession(sessionStorageKey, {
      explicitNewChat: true,
      ticketChats: compactTicketChatsForStorage(ticketChats),
      pendingTicketChatTurn,
      offlineSimulated,
      speechLang,
      speechLangManual,
      detectedLang: speechLangManual ? detectedLang : null,
      voiceReplyEnabled,
    });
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
                  dataUrl:
                    file.type.startsWith("image/") || file.type.startsWith("audio/")
                      ? resStr
                      : undefined,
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
    if (!listening) {
      setRecordingSeconds(0);
      return undefined;
    }
    const timer = setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [listening]);

  useEffect(() => {
    return () => {
      stopAudioPlayback();
      handleCancelSpeech();
    };
  }, [handleCancelSpeech]);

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

    // Cancel active recording cleanly when cross/cancel is clicked
    if (listening) {
      handleCancelSpeech();
      return;
    }

    cancelRecordingRef.current = false;
    sendAfterRecordingRef.current = null;
    speechTranscriptRef.current = "";

    // Prefer standard browser default mic (MediaRecorder) across all browsers
    if (
      typeof navigator !== "undefined" &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== "undefined"
    ) {
      try {
        stopAudioPlayback();
        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              channelCount: 1,
            },
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }
        audioStreamRef.current = stream;

        const candidateMimes = [
          "audio/webm;codecs=opus",
          "audio/webm",
          "audio/mp4",
          "audio/ogg;codecs=opus",
        ];
        const mimeType =
          candidateMimes.find((m) => MediaRecorder.isTypeSupported(m)) || "";
        let recorder;
        try {
          recorder = mimeType
            ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 24000 })
            : new MediaRecorder(stream, { audioBitsPerSecond: 24000 });
        } catch {
          recorder = mimeType
            ? new MediaRecorder(stream, { mimeType })
            : new MediaRecorder(stream);
        }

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

          const pendingSend = sendAfterRecordingRef.current;
          sendAfterRecordingRef.current = null;

          if (cancelRecordingRef.current) {
            cancelRecordingRef.current = false;
            audioChunksRef.current = [];
            return;
          }

          const actualMime = recorder.mimeType || mimeType || "audio/webm";
          const blob = new Blob(audioChunksRef.current, { type: actualMime });
          audioChunksRef.current = [];
          if (blob.size < 256) {
            if (pendingSend && (pendingSend.text.trim() || pendingSend.files.length > 0)) {
              setInputText("");
              setAttachedFiles([]);
              submitComposerTurn(pendingSend.text, pendingSend.files, false);
            } else {
              setError("Recording was too short or empty. Please try speaking again.");
            }
            return;
          }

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
              dataUrl: resStr,
              recordedViaMic: true,
            };
            if (pendingSend) {
              setInputText("");
              setAttachedFiles([]);
              await submitComposerTurn(
                pendingSend.text,
                [...pendingSend.files, voiceFile],
                true
              );
            } else {
              setAttachedFiles((prev) => [...prev, voiceFile]);
            }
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
    const resolvedRecognitionLang =
      speechLang && speechLang !== "auto"
        ? speechLang
        : detectedLang === "mr"
          ? "mr-IN"
          : detectedLang === "hi"
            ? "hi-IN"
            : "en-IN";
    recognition.lang = resolvedRecognitionLang;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => setListening(true);
    recognition.onend = async () => {
      setListening(false);
      recognitionRef.current = null;
      const pendingSend = sendAfterRecordingRef.current;
      sendAfterRecordingRef.current = null;
      const spoken = speechTranscriptRef.current.trim();
      speechTranscriptRef.current = "";

      if (cancelRecordingRef.current) {
        cancelRecordingRef.current = false;
        return;
      }
      if (pendingSend) {
        const combined = [pendingSend.text.trim(), spoken].filter(Boolean).join(" ").trim();
        if (combined || pendingSend.files.length > 0) {
          setInputText("");
          setAttachedFiles([]);
          await submitComposerTurn(combined, pendingSend.files, Boolean(spoken));
        } else {
          setError("No speech detected. Please try speaking again.");
        }
      }
    };
    recognition.onerror = (ev) => {
      setListening(false);
      recognitionRef.current = null;
      sendAfterRecordingRef.current = null;
      if (cancelRecordingRef.current || ev.error === "aborted") {
        cancelRecordingRef.current = false;
        return;
      }
      setError(`Voice capture error: ${ev.error || "unknown"}`);
    };
    recognition.onresult = (event) => {
      if (cancelRecordingRef.current) {
        cancelRecordingRef.current = false;
        return;
      }
      const transcript = event.results?.[0]?.[0]?.transcript || "";
      if (transcript) {
        speechTranscriptRef.current = speechTranscriptRef.current
          ? `${speechTranscriptRef.current} ${transcript}`
          : transcript;
        if (!sendAfterRecordingRef.current) {
          setInputText((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      }
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  const executePendingIntakeTurn = useCallback(
    async (turnRecord) => {
      if (!turnRecord?.payload) return;
      if (cancelledTurnIdsRef.current.has(turnRecord.id)) return;
      intakeAbortRef.current?.abort();
      const controller = new AbortController();
      intakeAbortRef.current = controller;
      setLoadingDraft(true);
      setError("");
      try {
        const res = await api.intakeDraft(turnRecord.payload, {
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          cancelledTurnIdsRef.current.has(turnRecord.id)
        ) {
          return;
        }
        const extracted = res.draft;
        const resolvedLang = normalizeShortLang(extracted?.language) || "en";
        setDetectedLang(resolvedLang);
        const isComplaint =
          res.requires_citizen_confirmation !== false &&
          extracted?.is_complaint !== false;

        setPendingIntakeTurn(null);
        resumingTurnIdRef.current = null;
        setOfflineNotice("");

        if (turnRecord.hadAudioAttachment && extracted?.spoken_transcript) {
          setMessages((prev) =>
            prev.map((m, idx) =>
              (turnRecord.id && m.clientTurnId === turnRecord.id) ||
              idx === turnRecord.userMsgIdx
                ? { ...m, text: `🎤 "${extracted.spoken_transcript}"` }
                : m
            )
          );
        }

        if (!isComplaint) {
          const replyText =
            extracted?.assistant_reply ||
            "Hello! Please describe your civic grievance along with your locality and taluka so I can prepare a ticket draft.";
          if (!turnRecord.payload.current_draft) {
            setDraft(null);
            setDraftImage(null);
          }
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
          if (turnRecord.wantVoice) {
            speakAssistantText(
              replyText,
              extracted?.language || "en",
              res.reply_audio_base64,
              res.reply_audio_mime_type,
              turnRecord.userMsgIdx + 1
            );
          }
          return;
        }

        const turnText =
          extracted?.spoken_transcript ||
          (turnRecord.cleanText !== "🎤 Voice message" ? turnRecord.effectiveText : "");
        setRawInputForConfirm((prev) =>
          turnRecord.payload.current_draft && prev
            ? turnText && !prev.includes(turnText)
              ? `${prev} | ${turnText}`
              : prev
            : turnText || turnRecord.effectiveText
        );
        const metaList = Array.isArray(turnRecord.payload.attachments)
          ? turnRecord.payload.attachments
          : [];
        if (metaList.length > 0) {
          setDraftAttachments((prev) =>
            turnRecord.payload.current_draft ? [...prev, ...metaList] : metaList
          );
        }

        if (extracted?.citizen_name) {
          setCitizenName(extracted.citizen_name);
        }
        if (extracted?.citizen_contact) {
          setCitizenContact(extracted.citizen_contact);
        }

        const prevCategoryId = turnRecord.payload.current_draft?.category_id;
        setDraft(extracted);
        if (extracted?.answers && typeof extracted.answers === "object") {
          setDraftAnswers((prev) => ({ ...(prev || {}), ...extracted.answers }));
        }
        if (turnRecord.imageAttachmentMeta) {
          setDraftImage({
            ...turnRecord.imageAttachmentMeta,
            verification: extracted.image_verification || null,
            verifying: false,
          });
        } else if (turnRecord.payload.current_draft && draftImage) {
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
          (resolvedLang === "mr"
            ? `तुमच्या तक्रारीचा मसुदा तयार आहे (${extracted.category_id}: ${extracted.category}). कृपया खालील तपशील तपासून सबमिट करा.`
            : resolvedLang === "hi"
              ? `आपकी शिकायत का ड्राफ्ट तैयार है (${extracted.category_id}: ${extracted.category})। कृपया नीचे विवरण जांचकर सबमिट करें।`
              : `I analyzed your grievance (${extracted.category_id}: ${extracted.category}, confidence ${(extracted.confidence * 100).toFixed(0)}%). Please review and confirm the structured card below before I create a ticket.`);

        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            text: localizedIntro,
            language: resolvedLang,
            audioBase64: res.reply_audio_base64 || null,
            audioMimeType: res.reply_audio_mime_type || "audio/mpeg",
          },
        ]);
        if (turnRecord.wantVoice) {
          speakAssistantText(
            localizedIntro,
            resolvedLang,
            res.reply_audio_base64,
            res.reply_audio_mime_type,
            turnRecord.userMsgIdx + 1
          );
        }
      } catch (err) {
        if (
          err?.name === "AbortError" ||
          controller.signal.aborted ||
          cancelledTurnIdsRef.current.has(turnRecord.id)
        ) {
          return;
        }
        const isTransient = !err?.status || err.status >= 500 || offlineSimulated;
        if (isTransient) {
          const parked = { ...turnRecord, queuedOffline: true };
          resumingTurnIdRef.current = parked.id;
          setPendingIntakeTurn(parked);
          setOfflineNotice(
            "Network issue detected — your complaint message and ongoing chat are safely preserved locally and will automatically resume when reconnected."
          );
        } else {
          setPendingIntakeTurn(null);
          resumingTurnIdRef.current = null;
          setError(err.message);
        }
      } finally {
        if (intakeAbortRef.current === controller) {
          intakeAbortRef.current = null;
          setLoadingDraft(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [offlineSimulated, draftImage]
  );

  const runDraftExtraction = async (
    textToAnalyze,
    filesForTurn = [],
    forceVoiceReply = false
  ) => {
    const cleanText = (textToAnalyze || "").trim();
    const audioOnlyVoiceTurn =
      !cleanText &&
      filesForTurn.length === 1 &&
      Boolean(filesForTurn[0]?.type?.startsWith("audio/") && filesForTurn[0]?.base64);
    const effectiveText =
      cleanText ||
      (audioOnlyVoiceTurn
        ? "🎤 Voice message"
        : filesForTurn.length > 0
          ? `Attached grievance evidence files: ${filesForTurn
            .map((f) => f.name)
            .join(", ")}`
          : "");
    if (!effectiveText) return;

    explicitNewChatRef.current = false;
    setSelectedTicket(null);
    setError("");
    setLastSubmittedResult(null);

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

    const undoSnapshot = {
      draft: draft ? { ...draft } : null,
      draftAnswers:
        draftAnswers && typeof draftAnswers === "object" ? { ...draftAnswers } : {},
      rawInputForConfirm,
      draftAttachments: Array.isArray(draftAttachments) ? [...draftAttachments] : [],
      draftImage:
        draftImage && (!draftImage.size || draftImage.size <= 1.2 * 1024 * 1024)
          ? { ...draftImage }
          : draftImage
            ? {
                name: draftImage.name,
                type: draftImage.type,
                size: draftImage.size,
                verification: draftImage.verification || null,
              }
            : null,
      restoreFiles: compactAttachmentsForStorage(filesForTurn),
    };

    const turnId = makeClientDraftId();
    const userMsgIdx = messages.length;
    const nextMessages = [
      ...messages,
      {
        clientTurnId: turnId,
        role: "user",
        text: effectiveText,
        undoText: cleanText,
        attachments: attachmentMeta,
        undoSnapshot,
      },
    ];
    setMessages(nextMessages);

    const wantVoice = Boolean(
      forceVoiceReply || voiceReplyEnabled || audioAttachment
    );

    const isOfflineNow =
      offlineSimulated ||
      (typeof navigator !== "undefined" && navigator.onLine === false);

    let activeGps = gpsAutoEnabled ? deviceLocationRef.current : null;
    if (
      gpsAutoEnabled &&
      !isOfflineNow &&
      activeGps?.status === "idle"
    ) {
      activeGps = await captureDeviceLocation({ timeoutMs: 3200 });
    }

    const deviceLocationPayload =
      gpsAutoEnabled && activeGps?.status === "ready" && activeGps.lat != null && activeGps.lon != null
        ? {
            lat: activeGps.lat,
            lon: activeGps.lon,
            accuracy_m: activeGps.accuracy_m,
            address: activeGps.address || null,
            landmark: activeGps.landmark || null,
            taluka: activeGps.taluka || null,
          }
        : null;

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

    const turnRecord = {
      id: turnId,
      cleanText,
      effectiveText,
      userMsgIdx,
      wantVoice,
      hadAudioAttachment: Boolean(audioAttachment),
      imageAttachmentMeta: imageAttachment
        ? {
            name: imageAttachment.name,
            type: imageAttachment.type,
            size: imageAttachment.size,
            base64: imageAttachment.base64,
            dataUrl: imageAttachment.dataUrl,
          }
        : null,
      queuedOffline: isOfflineNow,
      createdAt: new Date().toISOString(),
      payload: {
        raw_input:
          cleanText === "🎤 Voice message" || audioOnlyVoiceTurn
            ? ""
            : effectiveText,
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
        device_location: deviceLocationPayload,
        language_hint:
          speechLang && speechLang !== "auto"
            ? speechLang.split("-")[0]
            : "auto",
      },
    };

    setPendingIntakeTurn(turnRecord);
    if (latestSessionSnapshotRef.current) {
      const immediateSnapshot = {
        ...latestSessionSnapshotRef.current,
        explicitNewChat: false,
        messages: nextMessages.map(({ audioBase64, audioMimeType, ...rest }) => rest),
        inputText: "",
        attachedFiles: [],
        pendingIntakeTurn: turnRecord,
      };
      latestSessionSnapshotRef.current = immediateSnapshot;
      persistCitizenSession(sessionStorageKey, immediateSnapshot);
    }

    if (isOfflineNow) {
      resumingTurnIdRef.current = turnId;
      setLoadingDraft(false);
      setOfflineNotice(
        "You are offline — your complaint message is saved safely locally and will automatically process once connected."
      );
      return;
    }

    resumingTurnIdRef.current = turnId;
    await executePendingIntakeTurn(turnRecord);
  };

  const executePendingTicketChatTurn = useCallback(
    async (turnRecord) => {
      if (!turnRecord?.ticketId || !turnRecord?.payload) return;
      const tid = turnRecord.ticketId;
      setLoadingTicketChat(true);
      setError("");
      try {
        const res = await api.sendTicketChat(tid, turnRecord.payload);
        setPendingTicketChatTurn(null);
        resumingTicketTurnIdRef.current = null;
        setOfflineNotice("");

        const serverMessages = Array.isArray(res?.messages) ? res.messages : null;
        const replyText = res?.assistant_reply || "Follow-up recorded on your complaint.";
        const replyLang = normalizeShortLang(res?.language) || "en";
        setDetectedLang(replyLang);

        setTicketChats((prev) => {
          const existing = Array.isArray(prev[tid]) ? prev[tid] : [];
          if (serverMessages && serverMessages.length > 0) {
            const hydrated = serverMessages.map((m, idx) =>
              idx === serverMessages.length - 1 && m.role === "assistant"
                ? {
                    ...m,
                    audioBase64: res.reply_audio_base64 || null,
                    audioMimeType: res.reply_audio_mime_type || "audio/mpeg",
                  }
                : m
            );
            return { ...prev, [tid]: hydrated };
          }
          const updatedUser = existing.map((m) =>
            m.clientTurnId === turnRecord.id
              ? {
                  ...m,
                  text: res?.user_message || m.text,
                  pendingOffline: false,
                }
              : m
          );
          return {
            ...prev,
            [tid]: [
              ...updatedUser,
              {
                role: "assistant",
                text: replyText,
                language: replyLang,
                audioBase64: res.reply_audio_base64 || null,
                audioMimeType: res.reply_audio_mime_type || "audio/mpeg",
              },
            ],
          };
        });

        if (res?.ticket && selectedTicketRef.current?.ticket_id === tid) {
          setSelectedTicket(res.ticket);
        }
        if (turnRecord.wantVoice) {
          const nextIdx = `${tid}-${(ticketChatsRef.current[tid]?.length || 1) + 1}`;
          speakAssistantText(
            replyText,
            replyLang,
            res.reply_audio_base64,
            res.reply_audio_mime_type,
            nextIdx
          );
        }
        await onDataChanged();
      } catch (err) {
        const isTransient = !err?.status || err.status >= 500 || offlineSimulated;
        if (isTransient) {
          const parked = { ...turnRecord, queuedOffline: true };
          resumingTicketTurnIdRef.current = parked.id;
          setPendingTicketChatTurn(parked);
          setOfflineNotice(
            `Network issue detected — your message on ${tid} is safely preserved and will sync once reconnected.`
          );
        } else {
          setPendingTicketChatTurn(null);
          resumingTicketTurnIdRef.current = null;
          setError(err.message);
        }
      } finally {
        setLoadingTicketChat(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [offlineSimulated, onDataChanged]
  );

  const runTicketChatTurn = async (
    ticket,
    textToAnalyze,
    filesForTurn = [],
    forceVoiceReply = false
  ) => {
    if (!ticket?.ticket_id) return;
    const tid = ticket.ticket_id;
    const cleanText = (textToAnalyze || "").trim();
    const audioOnlyVoiceTurn =
      !cleanText &&
      filesForTurn.length === 1 &&
      Boolean(filesForTurn[0]?.type?.startsWith("audio/") && filesForTurn[0]?.base64);
    const effectiveText =
      cleanText ||
      (audioOnlyVoiceTurn
        ? "🎤 Voice follow-up"
        : filesForTurn.length > 0
          ? `Attached follow-up file(s): ${filesForTurn.map((f) => f.name).join(", ")}`
          : "");
    if (!effectiveText) return;

    explicitNewChatRef.current = false;
    setLastSubmittedResult(null);
    setError("");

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

    const existingList = Array.isArray(ticketChatsRef.current[tid])
      ? ticketChatsRef.current[tid]
      : [];
    const historyForTurn = existingList.slice(-6).map((m) => ({
      role: m.role,
      text: m.text,
    }));

    const turnId = makeClientDraftId();
    const isOfflineNow =
      offlineSimulated ||
      (typeof navigator !== "undefined" && navigator.onLine === false);
    const nextTicketMsgs = [
      ...existingList,
      {
        clientTurnId: turnId,
        role: "user",
        text: effectiveText,
        attachments: attachmentMeta,
        pendingOffline: isOfflineNow,
      },
    ];
    const nextTicketChats = {
      ...ticketChatsRef.current,
      [tid]: nextTicketMsgs,
    };
    setTicketChats(nextTicketChats);

    const wantVoice = Boolean(
      forceVoiceReply || voiceReplyEnabled || audioAttachment
    );

    const turnRecord = {
      id: turnId,
      ticketId: tid,
      effectiveText,
      wantVoice,
      queuedOffline: isOfflineNow,
      createdAt: new Date().toISOString(),
      payload: {
        message:
          cleanText === "🎤 Voice follow-up" || audioOnlyVoiceTurn
            ? ""
            : effectiveText,
        language:
          speechLang && speechLang !== "auto"
            ? speechLang.split("-")[0]
            : "auto",
        audio_base64: audioAttachment?.base64 || null,
        audio_mime_type: audioAttachment?.type || null,
        image_base64: imageAttachment?.base64 || null,
        image_mime_type: imageAttachment?.type || null,
        attachments: attachmentMeta,
        voice_reply: wantVoice,
        history: historyForTurn,
      },
    };

    setPendingTicketChatTurn(turnRecord);
    if (latestSessionSnapshotRef.current) {
      const immediateSnapshot = {
        ...latestSessionSnapshotRef.current,
        explicitNewChat: false,
        selectedTicketId: tid,
        inputText: "",
        attachedFiles: [],
        ticketChats: compactTicketChatsForStorage(nextTicketChats),
        pendingTicketChatTurn: turnRecord,
      };
      latestSessionSnapshotRef.current = immediateSnapshot;
      persistCitizenSession(sessionStorageKey, immediateSnapshot);
    }

    if (isOfflineNow) {
      resumingTicketTurnIdRef.current = turnId;
      setLoadingTicketChat(false);
      setOfflineNotice(
        `You are offline — your follow-up message on ${tid} is saved safely and will automatically send when reconnected.`
      );
      return;
    }

    resumingTicketTurnIdRef.current = turnId;
    await executePendingTicketChatTurn(turnRecord);
  };

  const submitComposerTurn = async (
    textToAnalyze,
    filesForTurn = [],
    forceVoiceReply = false
  ) => {
    const activeTicketTarget = selectedTicketRef.current;
    if (activeTicketTarget?.ticket_id) {
      await runTicketChatTurn(
        activeTicketTarget,
        textToAnalyze,
        filesForTurn,
        forceVoiceReply
      );
      return;
    }
    await runDraftExtraction(textToAnalyze, filesForTurn, forceVoiceReply);
  };

  const handleSendChat = async (e) => {
    e?.preventDefault();
    if (loadingDraft || loadingTicketChat) return;

    if (listening) {
      cancelRecordingRef.current = false;
      sendAfterRecordingRef.current = { text: inputText, files: attachedFiles };
      if (mediaRecorderRef.current) {
        try {
          if (mediaRecorderRef.current.state !== "inactive") {
            mediaRecorderRef.current.stop();
            return;
          }
        } catch {
          // fall through
        }
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
          return;
        } catch {
          // fall through
        }
      }
      sendAfterRecordingRef.current = null;
      setListening(false);
    }

    if (!inputText.trim() && attachedFiles.length === 0) {
      return;
    }
    const text = inputText;
    const files = attachedFiles;
    setInputText("");
    setAttachedFiles([]);
    await submitComposerTurn(text, files, false);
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
    if ((!draft && messages.length === 0) || savingDraft) return;
    setSavingDraft(true);
    setError("");
    setDraftNotice("");
    const targetDraftId = activeDraftId || makeClientDraftId();
    if (latestSessionSnapshotRef.current) {
      persistCitizenSession(sessionStorageKey, {
        ...latestSessionSnapshotRef.current,
        activeDraftId: targetDraftId,
      });
    }
    if (offlineSimulated || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      setActiveDraftId(targetDraftId);
      setDraftNotice(
        `Saved draft ${targetDraftId} locally (offline) — your chat will stay intact across refreshes and sync when back online.`
      );
      setSavingDraft(false);
      return;
    }
    try {
      const res = await api.saveDraft({
        draft_id: targetDraftId,
        user_email: user?.email || citizenEmail || "",
        messages: messages.map((m) => ({ role: m.role, text: m.text })),
        draft: {
          ...(draft && typeof draft === "object" ? draft : {}),
          citizen_name: citizenName,
          citizen_contact: citizenContact,
          citizen_email: citizenEmail,
          raw_input: rawInputForConfirm,
        },
        answers: draftAnswers,
        attachments_meta: draftAttachments,
      });
      setActiveDraftId(res.draft_id);
      lastSyncedFingerprintRef.current = buildDraftSyncFingerprint({
        messages,
        draft: draft && draft.category_id ? draft : null,
        draftAnswers,
        citizenName,
        citizenContact,
        citizenEmail,
        rawInputForConfirm,
        draftAttachments,
      });
      setDraftNotice(`Saved draft ${res.draft_id} — resume anytime without starting over.`);
      await loadSavedDrafts();
    } catch (err) {
      if (!err?.status || err.status >= 500) {
        setActiveDraftId(targetDraftId);
        setDraftNotice(
          `Saved draft ${targetDraftId} locally during network interruption — will sync to server once connected.`
        );
      } else {
        setError(err.message || "Could not save draft.");
      }
    } finally {
      setSavingDraft(false);
    }
  };

  const handleResumeSavedDraft = (saved) => {
    explicitNewChatRef.current = false;
    pendingSelectedTicketIdRef.current = null;
    setSelectedTicket(null);
    setLastSubmittedResult(null);
    setDraftImage(null);
    setPendingIntakeTurn(null);
    setError("");
    const dObj = saved.draft && typeof saved.draft === "object" ? saved.draft : {};
    const restoredDraft = dObj.category_id ? dObj : null;
    const restoredMsgs = Array.isArray(saved.messages) ? saved.messages : [];
    const restoredAnswers =
      saved.answers && typeof saved.answers === "object" ? saved.answers : {};
    setActiveDraftId(saved.draft_id);
    setMessages(restoredMsgs);
    setDraft(restoredDraft);
    setDraftAnswers(restoredAnswers);
    if (dObj.citizen_name) setCitizenName(dObj.citizen_name);
    if (dObj.citizen_contact) setCitizenContact(dObj.citizen_contact);
    if (dObj.citizen_email) setCitizenEmail(dObj.citizen_email);
    if (dObj.raw_input) setRawInputForConfirm(dObj.raw_input);
    setDraftAttachments(Array.isArray(saved.attachments_meta) ? saved.attachments_meta : []);
    lastSyncedFingerprintRef.current = buildDraftSyncFingerprint({
      messages: restoredMsgs,
      draft: restoredDraft,
      draftAnswers: restoredAnswers,
      citizenName: dObj.citizen_name || citizenName,
      citizenContact: dObj.citizen_contact || citizenContact,
      citizenEmail: dObj.citizen_email || citizenEmail,
      rawInputForConfirm: dObj.raw_input || rawInputForConfirm,
      draftAttachments: Array.isArray(saved.attachments_meta) ? saved.attachments_meta : [],
    });
    setDraftNotice(`Resumed saved draft ${saved.draft_id}.`);
  };

  const handleDeleteSavedDraft = async (draftId) => {
    try {
      await api.deleteDraft(draftId);
      if (activeDraftId === draftId) {
        setActiveDraftId(null);
        lastSyncedFingerprintRef.current = "";
      }
      await loadSavedDrafts();
    } catch {
      // Ignore error
    }
  };

  const queueOfflinePayload = (confirmPayload, reasonText, queuedByUserSim = false) => {
    const item = {
      idempotency_key: confirmPayload.idempotency_key,
      created_at: new Date().toISOString(),
      category_id: confirmPayload.category_id,
      summary: confirmPayload.description || confirmPayload.raw_input || "Pending civic grievance",
      queuedByUserSim: Boolean(queuedByUserSim),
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
      const tidNew = res.ticket.ticket_id;
      const isBg = Boolean(res?.background_processing);
      setSubmissionProgress({
        ticket_id: tidNew,
        done: !isBg,
        completed_count: isBg ? 1 : 7,
        total_count: 7,
        stages: [
          { key: "intake_handoff", status: "completed", detail: tidNew },
          { key: "image_forensics", status: isBg ? "running" : "completed", detail: "" },
          { key: "rag_retrieval", status: isBg ? "pending" : "completed", detail: "" },
          { key: "duplicate_clustering", status: isBg ? "pending" : "completed", detail: "" },
          { key: "policy_gate", status: isBg ? "pending" : "completed", detail: "" },
          { key: "predictive_sla", status: isBg ? "pending" : "completed", detail: "" },
          { key: "action_executor", status: isBg ? "pending" : "completed", detail: "" },
        ],
      });
      setSessionTicketIds((prev) =>
        prev.includes(res.ticket.ticket_id) ? prev : [res.ticket.ticket_id, ...prev]
      );
    }
    explicitNewChatRef.current = true;
    hasLocalDraftStateRef.current = false;
    lastSyncedFingerprintRef.current = "";
    setDraft(null);
    setDraftAnswers({});
    setActiveDraftId(null);
    setRawInputForConfirm("");
    setDraftAttachments([]);
    setDraftImage(null);
    setDraftNotice("");
    persistCitizenSession(sessionStorageKey, {
      explicitNewChat: true,
      selectedTicketId: res?.ticket?.ticket_id || null,
      ticketChats: compactTicketChatsForStorage(ticketChatsRef.current),
      pendingTicketChatTurn,
      offlineSimulated,
      speechLang,
      speechLangManual,
      detectedLang: normalizeShortLang(res?.ticket?.language) || detectedLang,
      voiceReplyEnabled,
    });
    const confirmLang = res.ticket?.language || "en";
    const isIdentityProtected = Boolean(res.ticket?.identity_hiding);
    const confirmMsg = viaRetry
      ? `Queued submission synced cleanly as ${res.ticket.ticket_id} (replayed=${Boolean(res.replayed)}; zero duplicates created).`
      : isIdentityProtected
        ? confirmLang === "mr"
          ? `तुमची गोपनीय तक्रार ${res.ticket.ticket_id} नोंदवली आहे! ओळख सुरक्षित ठेवण्यासाठी Email व SMS पाठवले जाणार नाहीत — सर्व अपडेट्स थेट याच तक्रार चॅटमध्ये दिसतील.`
          : confirmLang === "hi"
            ? `आपकी गोपनीय शिकायत ${res.ticket.ticket_id} दर्ज हो गई है! आपकी पहचान सुरक्षित रखने के लिए Email और SMS बंद रखे गए हैं — सभी अपडेट सीधे यहीं शिकायत चैट में मिलेंगे।`
            : `Confidential Ticket ${res.ticket.ticket_id} submitted! To protect your identity, Email & SMS are disabled — all status updates will appear directly in your complaint chat here.`
        : res?.background_processing
          ? confirmLang === "mr"
            ? `तुमची तक्रार ${res.ticket.ticket_id} त्वरित नोंदवली आहे! पार्श्वभूमीत AI पडताळणी, संबंधित गट तपासणी, SLA अंदाज आणि Email/SMS पुष्टी सुरू आहे.`
            : confirmLang === "hi"
              ? `आपकी शिकायत ${res.ticket.ticket_id} तुरंत दर्ज हो गई है! बैकग्राउंड में AI सत्यापन, डुप्लिकेट क्लस्टरिंग, SLA आकलन और Email/SMS पुष्टि चल रही है।`
              : `Ticket ${res.ticket.ticket_id} submitted! AI verification, duplicate clustering, SLA forecasting & Email/SMS confirmations are running in the background.`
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
    if (res?.ticket?.ticket_id) {
      loadTicketChat(res.ticket.ticket_id).catch(() => {});
    }
    // Refresh background lists without blocking the submit button / confirmation completion
    Promise.all([onDataChanged(), loadSavedDrafts()]).catch(() => {});
    if (res?.background_processing) {
      setTimeout(() => {
        onDataChanged().catch(() => {});
        if (res?.ticket?.ticket_id) loadTicketChat(res.ticket.ticket_id).catch(() => {});
      }, 3500);
      setTimeout(() => {
        onDataChanged().catch(() => {});
        if (res?.ticket?.ticket_id) loadTicketChat(res.ticket.ticket_id).catch(() => {});
      }, 8500);
    }
  };

  const handleConfirmSubmit = async () => {
    if (!draft || submitting) return;
    setError("");
    setOfflineNotice("");

    const cleanTaluka = String(draft.taluka || "").trim();
    const cleanAddress = String(draft.location || "").trim();
    const cleanLandmark = String(draft.landmark || draftAnswers?.landmark || "").trim();
    const addressIsJustTaluka =
      cleanTaluka && cleanAddress.toLowerCase() === cleanTaluka.toLowerCase();
    if (!cleanTaluka || !cleanAddress || addressIsJustTaluka || !cleanLandmark) {
      setError(
        "Please fill in your Taluka, Full Address (street/colony/ward), and Nearest Landmark — or type/speak them in chat — before submitting."
      );
      return;
    }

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
      location: cleanAddress,
      landmark: cleanLandmark,
      taluka: cleanTaluka,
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
      draft_token: draft.draft_token || undefined,
      async_pipeline: true,
    };

    if (offlineSimulated || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      queueOfflinePayload(
        confirmPayload,
        `Network is offline — grievance queued locally with idempotency key ${confirmPayload.idempotency_key}. Retrying later will create strictly 1 ticket.`,
        offlineSimulated
      );
      setSubmitting(false);
      return;
    }

    try {
      const res = await api.confirmGrievance(confirmPayload);
      await finalizeSubmittedTicket(res, false);
    } catch (err) {
      if (!err?.status || err.status >= 500) {
        queueOfflinePayload(
          confirmPayload,
          `Connection interrupted during submit — saved to offline retry queue (${confirmPayload.idempotency_key}). No data lost.`,
          false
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

  // Auto-resume interrupted / offline chat extraction on page load or reconnect
  useEffect(() => {
    const isOnlineNow =
      typeof navigator === "undefined" || navigator.onLine !== false;
    if (
      pendingIntakeTurn &&
      !loadingDraft &&
      !offlineSimulated &&
      isOnlineNow &&
      resumingTurnIdRef.current !== pendingIntakeTurn.id
    ) {
      resumingTurnIdRef.current = pendingIntakeTurn.id;
      executePendingIntakeTurn(pendingIntakeTurn);
    }
  }, [pendingIntakeTurn, loadingDraft, offlineSimulated, executePendingIntakeTurn]);

  // Auto-resume interrupted / offline per-ticket follow-up chat on page load or reconnect
  useEffect(() => {
    const isOnlineNow =
      typeof navigator === "undefined" || navigator.onLine !== false;
    if (
      pendingTicketChatTurn &&
      !loadingTicketChat &&
      !offlineSimulated &&
      isOnlineNow &&
      resumingTicketTurnIdRef.current !== pendingTicketChatTurn.id
    ) {
      resumingTicketTurnIdRef.current = pendingTicketChatTurn.id;
      executePendingTicketChatTurn(pendingTicketChatTurn);
    }
  }, [pendingTicketChatTurn, loadingTicketChat, offlineSimulated, executePendingTicketChatTurn]);

  // Auto-submit real-network-dropped submissions on mount if device is back online
  useEffect(() => {
    const isOnlineNow =
      typeof navigator === "undefined" || navigator.onLine !== false;
    if (offlineSimulated || !isOnlineNow || retryingQueue) return;
    const autoRecoverable = pendingQueue.filter((item) => !item.queuedByUserSim);
    if (autoRecoverable.length > 0) {
      handleRetryPendingItem(autoRecoverable[0].idempotency_key);
    }
  }, [offlineSimulated, pendingQueue, retryingQueue, handleRetryPendingItem]);

  useEffect(() => {
    const onBackOnline = () => {
      resumingTurnIdRef.current = null;
      resumingTicketTurnIdRef.current = null;
      if (!offlineSimulated) {
        if (pendingTicketChatTurn && !loadingTicketChat) {
          executePendingTicketChatTurn(pendingTicketChatTurn);
        }
        if (pendingIntakeTurn && !loadingDraft) {
          executePendingIntakeTurn(pendingIntakeTurn);
        }
        if (pendingQueue.length > 0) {
          handleRetryPendingItem(null);
        }
      }
    };
    window.addEventListener("online", onBackOnline);
    return () => window.removeEventListener("online", onBackOnline);
  }, [
    offlineSimulated,
    pendingTicketChatTurn,
    loadingTicketChat,
    pendingIntakeTurn,
    loadingDraft,
    pendingQueue.length,
    executePendingTicketChatTurn,
    executePendingIntakeTurn,
    handleRetryPendingItem,
  ]);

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
  const isWelcomeView =
    !selectedTicket &&
    !draft &&
    !activeDisplayedTicket &&
    messages.length === 0 &&
    !loadingDraft;

  const renderComposer = (centered = false) => (
    <form
      onSubmit={handleSendChat}
      className={`${
        centered ? "max-w-3xl" : "max-w-5xl"
      } w-full mx-auto rounded-[28px] border border-[#dfe3dc] bg-white focus-within:border-[#28645b] px-3.5 py-2 shadow-[0_8px_24px_rgba(13,36,41,0.06)] transition`}
    >
      {/* Attached File Pills */}
      {attachedFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pb-2 mb-2 border-b border-[#dfe3dc]">
          {attachedFiles.map((f, idx) => (
            <div key={idx} className="v-chip py-1">
              {f.type.startsWith("image/") ? (
                <ImageIcon className="w-3.5 h-3.5 text-[#28645b]" />
              ) : f.type.startsWith("audio/") ? (
                <FileAudio className="w-3.5 h-3.5 text-[#28645b]" />
              ) : (
                <FileText className="w-3.5 h-3.5 text-[#647478]" />
              )}
              <span className="max-w-[140px] truncate text-[#0d2429]">
                {f.name}
              </span>
              {f.type.startsWith("audio/") && f.dataUrl && (
                <audio
                  controls
                  src={f.dataUrl}
                  aria-label={`Preview ${f.name}`}
                  className="h-6 max-w-[170px]"
                />
              )}
              <button
                type="button"
                onClick={() => removeAttachment(idx)}
                title={`Remove ${f.name}`}
                aria-label={`Remove ${f.name}`}
                className="text-[#647478] hover:text-[#b91c1c] ml-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,application/pdf,audio/*,.doc,.docx,.txt"
        onChange={handleFileChange}
        className="hidden"
      />

      <div className="flex items-end gap-2">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Attach photos, PDFs, documents, or audio"
          aria-label="Attach files"
          className="w-9 h-9 rounded-full text-[#0d2429] hover:bg-[#edf0e9] grid place-items-center shrink-0 transition"
        >
          <Plus className="w-4 h-4" />
        </button>

        <textarea
          ref={composerTextareaRef}
          rows={1}
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            selectedTicket?.ticket_id
              ? `Reply or add details to ${selectedTicket.ticket_id} (stays on this complaint)...`
              : "Message Saahayak in मराठी, हिंदी, or English..."
          }
          className="flex-1 resize-none bg-transparent text-sm text-[#0d2429] placeholder:text-[#647478]/65 focus:outline-none py-2 max-h-32 overflow-y-auto no-scrollbar leading-snug"
        />

        <div className="flex items-center gap-1.5 shrink-0 pb-0.5">
          {!selectedTicket?.ticket_id && (
            <button
              type="button"
              onClick={handleToggleGps}
              aria-pressed={gpsAutoEnabled}
              aria-label={gpsAutoEnabled ? "Turn off device GPS" : "Turn on device GPS"}
              title={
                !gpsAutoEnabled
                  ? "GPS is OFF — click to turn ON and use device location"
                  : deviceLocation.status === "ready"
                  ? `GPS is ON (${deviceLocation.address || deviceLocation.taluka}) — click to turn OFF`
                  : deviceLocation.status === "denied"
                  ? "GPS permission blocked in browser — allow location or click to turn OFF"
                  : deviceLocation.status === "error" || deviceLocation.status === "unavailable"
                  ? `GPS could not get coordinates (${deviceLocation.errorMessage || "turn on Windows/Browser Location"}). Click to turn OFF.`
                  : deviceLocation.status === "locating"
                  ? "Locating device GPS... Click to turn OFF"
                  : "GPS is ON — click to turn OFF"
              }
              className={`inline-flex items-center gap-1.5 h-9 rounded-full border px-3 font-mono text-[11px] transition max-w-[148px] ${
                !gpsAutoEnabled
                  ? "bg-[#f7f6f1] border-[#dfe3dc] text-[#647478] hover:border-[#28645b] hover:text-[#0d2429]"
                  : deviceLocation.status === "locating"
                  ? "bg-[#f7f6f1] border-[#28645b]/50 text-[#28645b] animate-pulse font-bold"
                  : deviceLocation.status === "denied" ||
                    deviceLocation.status === "unavailable" ||
                    deviceLocation.status === "error"
                  ? "bg-[#fdeaea] border-[#f2b8b5] text-[#7f1d1d] font-bold"
                  : "bg-[#edf6d4] border-[#b9d95e] text-[#15803d] font-bold"
              }`}
            >
              <LocateFixed className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {!gpsAutoEnabled
                  ? "GPS OFF"
                  : deviceLocation.status === "locating"
                  ? "GPS..."
                  : deviceLocation.status === "denied"
                  ? "GPS Denied"
                  : deviceLocation.status === "unavailable"
                  ? "GPS N/A"
                  : deviceLocation.status === "error"
                  ? "GPS Retry"
                  : deviceLocation.taluka
                  ? `${deviceLocation.taluka} • ON`
                  : "GPS ON"}
              </span>
            </button>
          )}

          <select
            aria-label="Speech language"
            value={speechLang}
            onChange={(e) => {
              const nextVal = e.target.value;
              setSpeechLang(nextVal);
              setSpeechLangManual(nextVal !== "auto");
              if (nextVal !== "auto") {
                setDetectedLang(normalizeShortLang(nextVal));
              }
            }}
            className="h-9 rounded-full border border-[#dfe3dc] bg-[#f7f6f1] px-2.5 font-mono text-[11px] text-[#0d2429] focus:outline-none focus:border-[#28645b]"
          >
            {SPEECH_LANGS.map((l) => (
              <option key={l.code} value={l.code} className="bg-[#f7f6f1] text-[#0d2429]">
                {l.code === "auto"
                  ? detectedLang
                    ? `Auto • ${formatDetectedLangLabel(detectedLang)}`
                    : l.label
                  : l.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              if (voiceReplyEnabled) stopAudioPlayback();
              setVoiceReplyEnabled((v) => !v);
            }}
            title={voiceReplyEnabled ? "Voice replies on" : "Voice replies off"}
            aria-label="Toggle voice replies"
            className={`w-9 h-9 rounded-full grid place-items-center transition ${
              voiceReplyEnabled
                ? "bg-[#edf0e9] text-[#28645b]"
                : "text-[#647478] hover:bg-[#edf0e9]/60"
            }`}
          >
            {voiceReplyEnabled ? (
              <Volume2 className="w-4 h-4" />
            ) : (
              <VolumeX className="w-4 h-4" />
            )}
          </button>

          {listening && (
            <span className="v-chip animate-pulse">
              <span className="w-1.5 h-1.5 rounded-full bg-[#b91c1c]" />
              <span className="text-[#991b1b]">
                REC {String(Math.floor(recordingSeconds / 60)).padStart(1, "0")}:
                {String(recordingSeconds % 60).padStart(2, "0")}
              </span>
            </span>
          )}

          <button
            type="button"
            onClick={handleToggleSpeech}
            title={
              listening
                ? "Cancel recording (discard voice)"
                : speechLang === "auto"
                  ? `Record voice message (Auto-detect: ${formatDetectedLangLabel(detectedLang)})`
                  : `Record voice message (${speechLang})`
            }
            aria-label={listening ? "Cancel voice recording" : "Start voice recording"}
            className={
              listening
                ? "w-9 h-9 rounded-full border border-[#b91c1c]/70 text-[#991b1b] hover:border-[#b91c1c] grid place-items-center transition"
                : "w-9 h-9 rounded-full text-[#28645b] hover:bg-[#edf0e9] grid place-items-center transition"
            }
          >
            {listening ? <X className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>

          <button
            type="submit"
            disabled={
              loadingDraft ||
              loadingTicketChat ||
              (!listening && !inputText.trim() && attachedFiles.length === 0)
            }
            title={
              listening
                ? "Stop recording and submit voice message"
                : selectedTicket?.ticket_id
                  ? `Send message on ${selectedTicket.ticket_id}`
                  : "Send grievance"
            }
            aria-label={listening ? "Submit recorded voice message" : "Send grievance"}
            className="w-9 h-9 rounded-full bg-[#0d2429] text-white hover:bg-[#17383e] grid place-items-center disabled:opacity-35 transition shrink-0"
          >
            <ArrowUp className="w-4 h-4" />
          </button>
        </div>
      </div>
    </form>
  );

  const renderNoticeBanners = () => (
    <>
      {offlineNotice && (
        <div className="p-3.5 rounded-2xl bg-[#fceee6] border border-[#b45309]/50 font-mono text-xs text-[#7c381f] flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <WifiOff className="w-4 h-4 text-[#b45309] shrink-0 mt-0.5" />
            <span>{offlineNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setOfflineNotice("")}
            className="text-[#b45309] hover:text-[#0d2429] underline shrink-0"
          >
            DISMISS
          </button>
        </div>
      )}

      {draftNotice && (
        <div className="p-3 rounded-2xl bg-[#eef3e7] border border-[#28645b]/50 font-mono text-xs text-[#28645b] flex items-center justify-between gap-2">
          <span>{draftNotice}</span>
          <button
            type="button"
            onClick={() => setDraftNotice("")}
            className="text-[#647478] hover:text-[#0d2429] underline shrink-0"
          >
            DISMISS
          </button>
        </div>
      )}
    </>
  );

  const renderPendingTicketChatCard = () =>
    pendingTicketChatTurn &&
    selectedTicket?.ticket_id === pendingTicketChatTurn.ticketId &&
    !loadingTicketChat && (
      <div className="p-4 rounded-2xl bg-[#fceee6] border border-[#b45309]/50 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-[#b45309] flex items-center gap-1.5 uppercase">
            <WifiOff className="w-4 h-4 text-[#b45309]" />
            Pending Offline Follow-up on {pendingTicketChatTurn.ticketId}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loadingTicketChat}
              onClick={() => {
                resumingTicketTurnIdRef.current = null;
                executePendingTicketChatTurn(pendingTicketChatTurn);
              }}
              className="btn-pill btn-dark px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              RETRY MESSAGE
            </button>
            <button
              type="button"
              onClick={() => {
                resumingTicketTurnIdRef.current = null;
                setPendingTicketChatTurn(null);
              }}
              className="btn-pill btn-ghost px-2.5 py-1.5 font-mono text-[11px]"
            >
              Dismiss
            </button>
          </div>
        </div>
        <p className="text-[#0d2429] font-medium truncate">
          “{pendingTicketChatTurn.effectiveText}”
        </p>
      </div>
    );

  const handleUndoUserMessage = useCallback(
    (msgIdx) => {
      const targetMsg = messages[msgIdx];
      if (!targetMsg || targetMsg.role !== "user") return;

      for (let i = msgIdx; i < messages.length; i += 1) {
        if (messages[i]?.clientTurnId) {
          cancelledTurnIdsRef.current.add(messages[i].clientTurnId);
        }
      }
      if (intakeAbortRef.current) {
        intakeAbortRef.current.abort();
        intakeAbortRef.current = null;
      }
      stopAudioPlayback();
      setLoadingDraft(false);
      setError("");
      setOfflineNotice("");

      if (
        pendingIntakeTurn &&
        (pendingIntakeTurn.id === targetMsg.clientTurnId ||
          pendingIntakeTurn.userMsgIdx >= msgIdx)
      ) {
        resumingTurnIdRef.current = null;
        setPendingIntakeTurn(null);
      }

      const snap = targetMsg.undoSnapshot;
      setMessages(messages.slice(0, msgIdx));
      if (snap) {
        setDraft(snap.draft || null);
        setDraftAnswers(snap.draftAnswers || {});
        setRawInputForConfirm(snap.rawInputForConfirm || "");
        setDraftAttachments(snap.draftAttachments || []);
        setDraftImage(snap.draftImage || null);
        setAttachedFiles(
          Array.isArray(snap.restoreFiles) ? snap.restoreFiles : []
        );
      } else if (msgIdx === 0) {
        setDraft(null);
        setDraftAnswers({});
        setRawInputForConfirm("");
        setDraftAttachments([]);
        setDraftImage(null);
        setAttachedFiles([]);
      }

      let editable =
        typeof targetMsg.undoText === "string"
          ? targetMsg.undoText
          : String(targetMsg.text || "");
      if (!editable && typeof targetMsg.text === "string") {
        if (targetMsg.text.startsWith("🎤")) {
          editable = targetMsg.text.replace(/^🎤\s*"?/, "").replace(/"$/, "");
        } else if (!targetMsg.text.startsWith("Attached grievance evidence")) {
          editable = targetMsg.text;
        }
      }
      setInputText(editable);
      requestAnimationFrame(() => composerTextareaRef.current?.focus({ preventScroll: true }));
    },
    [messages, pendingIntakeTurn, stopAudioPlayback]
  );

  const handleUndoPendingTicketMessage = useCallback(
    (ticketId, msgIdx) => {
      const list = ticketChatsRef.current[ticketId] || [];
      const targetMsg = list[msgIdx];
      if (!targetMsg || targetMsg.role !== "user" || !targetMsg.pendingOffline) {
        return;
      }
      stopAudioPlayback();
      if (pendingTicketChatTurn?.id === targetMsg.clientTurnId) {
        resumingTicketTurnIdRef.current = null;
        setPendingTicketChatTurn(null);
      }
      setTicketChats((prev) => ({
        ...prev,
        [ticketId]: (prev[ticketId] || []).slice(0, msgIdx),
      }));
      setOfflineNotice("");
      const editable = String(targetMsg.text || "")
        .replace(/^🎤\s*"?/, "")
        .replace(/"$/, "");
      if (!editable.startsWith("Attached follow-up file")) {
        setInputText(editable);
      }
      requestAnimationFrame(() => composerTextareaRef.current?.focus({ preventScroll: true }));
    },
    [pendingTicketChatTurn, stopAudioPlayback]
  );

  const renderChatBubble = (msg, keyId, speakKey, onUndo = null) => (
    <div
      key={keyId}
      className={`flex items-start gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
    >
      {msg.role === "assistant" && (
        <div className="w-8 h-8 rounded-xl bg-white border border-[#dfe3dc] text-[#28645b] flex items-center justify-center shrink-0 mt-0.5">
          <Bot className="w-4 h-4" />
        </div>
      )}
      <div
        className={`flex flex-col max-w-[82%] ${
          msg.role === "user" ? "items-end" : "items-start"
        }`}
      >
        <div
          className={`px-4 py-3 text-sm leading-relaxed space-y-2 border rounded-2xl ${
            msg.role === "user"
              ? "bg-[#0d2429] border-[#0d2429] text-white"
              : msg.action_type === "OFFICER_CHAT_UPDATE"
                ? "bg-[#f7f6f1] border-[#28645b]/40 text-[#0d2429]"
                : "bg-white border-[#dfe3dc] text-[#0d2429]"
          }`}
        >
          {msg.action_type === "OFFICER_CHAT_UPDATE" && (
            <div className="inline-flex items-center gap-1.5 font-mono text-[10.5px] font-bold text-[#28645b] bg-white border border-[#28645b]/30 px-2 py-0.5 rounded-full">
              <Clock className="w-3 h-3" />
              <span>
                {msg.actor === "HUMAN_OFFICER"
                  ? "OFFICER UPDATE"
                  : msg.actor === "AI_SYSTEM"
                    ? "IN-APP NOTIFICATION"
                    : msg.actor || "COMPLAINT UPDATE"}
              </span>
            </div>
          )}
          <p className="whitespace-pre-line">{msg.text}</p>
          {msg.role === "assistant" && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() =>
                  speakingIdx === speakKey
                    ? stopAudioPlayback()
                    : speakAssistantText(
                        msg.text,
                        msg.language || "en",
                        msg.audioBase64 || null,
                        msg.audioMimeType || "audio/mpeg",
                        speakKey
                      )
                }
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10.5px] text-[#28645b] hover:bg-[#edf0e9] transition"
              >
                {speakingIdx === speakKey ? (
                  <>
                    <VolumeX className="w-3.5 h-3.5" />
                    <span>STOP</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>LISTEN</span>
                  </>
                )}
              </button>
            </div>
          )}
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {msg.attachments.map((f, idx) => (
                <span key={idx} className="v-chip text-[11px]">
                  <Paperclip className="w-3 h-3 text-[#28645b]" />
                  <span>{f.name}</span>
                </span>
              ))}
            </div>
          )}
        </div>
        {msg.role === "user" && typeof onUndo === "function" && (
          <div className="mt-1 flex items-center justify-end pr-1">
            <button
              type="button"
              onClick={onUndo}
              title="Undo & edit message"
              aria-label="Undo and edit message"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-mono text-[11px] text-[#647478] hover:text-[#0d2429] hover:bg-[#edf0e9] transition"
            >
              <Undo2 className="w-3 h-3" />
              <span>Undo</span>
            </button>
          </div>
        )}
      </div>
      {msg.role === "user" && (
        <div className="w-8 h-8 rounded-xl bg-[#edf0e9] border border-[#dfe3dc] text-[#0d2429] flex items-center justify-center shrink-0 mt-0.5">
          <User className="w-4 h-4" />
        </div>
      )}
    </div>
  );

  const renderPendingIntakeCard = () =>
    pendingIntakeTurn &&
    !loadingDraft && (
      <div className="p-4 rounded-2xl bg-[#fceee6] border border-[#b45309]/50 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-[#b45309] flex items-center gap-1.5 uppercase">
            <WifiOff className="w-4 h-4 text-[#b45309]" />
            Pending Offline Message
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loadingDraft}
              onClick={() => {
                resumingTurnIdRef.current = null;
                executePendingIntakeTurn(pendingIntakeTurn);
              }}
              className="btn-pill btn-dark px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              RETRY MESSAGE
            </button>
            <button
              type="button"
              onClick={() => {
                resumingTurnIdRef.current = null;
                setPendingIntakeTurn(null);
              }}
              className="btn-pill btn-ghost px-2.5 py-1.5 font-mono text-[11px]"
            >
              Dismiss
            </button>
          </div>
        </div>
        <p className="text-[#0d2429] font-medium truncate">
          “{pendingIntakeTurn.effectiveText}”
        </p>
      </div>
    );

  const renderPendingQueueCard = () =>
    pendingQueue.length > 0 && (
      <div className="p-4 rounded-2xl bg-[#fceee6] border border-[#b45309]/50 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-[#b45309] flex items-center gap-1.5 uppercase">
            <WifiOff className="w-4 h-4 text-[#b45309]" />
            Pending Offline Submissions Queue ({pendingQueue.length})
          </div>
          <button
            type="button"
            disabled={retryingQueue}
            onClick={() => handleRetryPendingItem(null)}
            className="btn-pill btn-dark px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${retryingQueue ? "animate-spin" : ""}`} />
            {retryingQueue ? "SYNCING..." : "RETRY ALL PENDING"}
          </button>
        </div>
        <div className="space-y-2">
          {pendingQueue.map((item) => (
            <div
              key={item.idempotency_key}
              className="p-3 rounded-xl bg-[#f7f6f1] border border-[#dfe3dc] flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="font-mono text-[10px] text-[#28645b]">
                  {item.idempotency_key} • {item.category_id}
                </div>
                <p className="text-[#0d2429] truncate mt-0.5">{item.summary}</p>
              </div>
              <button
                type="button"
                disabled={offlineSimulated || retryingQueue}
                onClick={() => handleRetryPendingItem(item.idempotency_key)}
                className="shrink-0 btn-pill btn-ghost px-2.5 py-1.5 font-mono text-[11px] disabled:opacity-40"
              >
                Retry Submit
              </button>
            </div>
          ))}
        </div>
      </div>
    );

  return (
    <div className="relative bg-[#f7f6f1] flex-1 overflow-x-clip flex min-h-[calc(100vh-58px)]">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-[#0d2429]/20 z-20 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Collapsible Left Sidebar (ChatGPT-style layout with existing Saahayak palette) */}
      {sidebarOpen && (
        <aside className="fixed md:sticky inset-y-0 md:top-[58px] md:bottom-auto md:self-start md:h-[calc(100vh-58px)] left-0 z-30 w-[260px] border-r border-[#dfe3dc] bg-white overflow-hidden flex flex-col shrink-0">
          {/* Sidebar Top Icons + New Chat */}
          <div className="px-2.5 pt-3 pb-2 space-y-1.5">
            <div className="flex items-center justify-between px-1.5 pb-1">
              <span className="text-sm font-bold tracking-tight text-[#0d2429]">
                Saahayak
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSidebarSearchOpen((v) => !v)}
                  title="Search complaint history"
                  aria-label="Search complaint history"
                  className={`p-1.5 rounded-lg transition ${
                    sidebarSearchOpen || ticketSearch
                      ? "bg-[#edf0e9] text-[#0d2429]"
                      : "text-[#647478] hover:bg-[#edf0e9]/70 hover:text-[#0d2429]"
                  }`}
                >
                  <Search className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  title="Close sidebar"
                  aria-label="Close sidebar"
                  className="p-1.5 rounded-lg text-[#647478] hover:bg-[#edf0e9]/70 hover:text-[#0d2429] transition"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={startNewChat}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-[#f7f6f1] hover:bg-[#edf0e9] text-[13px] font-semibold text-[#0d2429] transition text-left"
            >
              <SquarePen className="w-4 h-4 text-[#28645b] shrink-0" />
              <span>New chat</span>
            </button>

            {(sidebarSearchOpen || ticketSearch) && (
              <div className="pt-1">
                <input
                  type="text"
                  value={ticketSearch}
                  onChange={(e) => setTicketSearch(e.target.value)}
                  placeholder="Search Ticket ID, Incident, Taluka..."
                  className="w-full text-xs rounded-xl border border-[#dfe3dc] px-3 py-1.5 bg-[#f7f6f1] text-[#0d2429] placeholder-[#647478]/65 focus:outline-none focus:border-[#28645b]"
                />
              </div>
            )}
          </div>

          {/* Scrollable History Lists */}
          <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-5">
            {/* Saved Unfinished Drafts (Extension 05) */}
            {savedDrafts.length > 0 && (
              <div className="space-y-1">
                <div className="px-2.5 pb-1 text-[11px] font-semibold text-[#647478]">
                  Saved drafts ({savedDrafts.length})
                </div>
                {savedDrafts.map((sd) => (
                  <div
                    key={sd.draft_id}
                    className={`group flex items-start justify-between gap-1.5 px-2.5 py-2 rounded-xl cursor-pointer transition ${
                      activeDraftId === sd.draft_id
                        ? "bg-[#edf0e9] text-[#0d2429]"
                        : "hover:bg-[#edf0e9]/60 text-[#0d2429]"
                    }`}
                    onClick={() => handleResumeSavedDraft(sd)}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium truncate">
                        {sd.draft?.description || sd.draft?.raw_input || "Saved grievance draft"}
                      </div>
                      <div className="text-[10.5px] font-mono text-[#28645b] truncate">
                        {sd.draft_id}
                        {sd.flagged_for_human_at
                          ? " • Urgent reminder"
                          : sd.reminder_sent_at
                            ? " • Reminder sent"
                            : " • Resume"}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteSavedDraft(sd.draft_id);
                      }}
                      title="Discard draft"
                      className="text-[#647478] hover:text-[#0d2429] p-0.5 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Complaints History */}
            <div className="space-y-0.5">
              <div className="px-2.5 pb-1 text-[11px] font-semibold text-[#647478]">
                Complaints history
              </div>

              {filteredTrackerTickets.length === 0 ? (
                <div className="px-2.5 py-3 text-xs text-[#647478]">
                  No complaints yet
                </div>
              ) : (
                filteredTrackerTickets.map((t) => {
                  const isActive = selectedTicket?.ticket_id === t.ticket_id;
                  return (
                    <button
                      key={t.ticket_id}
                      type="button"
                      onClick={() => selectComplaintFromHistory(t)}
                      className={`w-full text-left px-2.5 py-2 rounded-xl transition flex flex-col gap-0.5 ${
                        isActive
                          ? "bg-[#edf0e9] text-[#0d2429]"
                          : "hover:bg-[#edf0e9]/60 text-[#0d2429]/90"
                      }`}
                    >
                      <span className={`text-[13px] truncate ${isActive ? "font-semibold" : "font-normal"}`}>
                        {t.description || t.raw_input}
                      </span>
                      <span className="font-mono text-[10.5px] text-[#647478] truncate">
                        {t.ticket_id} • {t.status}
                        {Number(t.chat_update_count || 0) > 0 && (
                          <span className="text-[#28645b] font-semibold">
                            {" "}• {t.chat_update_count} update{t.chat_update_count === 1 ? "" : "s"}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Sidebar Footer: Logged-in Citizen */}
          <div className="p-3 border-t border-[#dfe3dc] bg-white flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-[#edf0e9] border border-[#dfe3dc] text-[#28645b] flex items-center justify-center font-bold text-xs shrink-0">
              {(user?.name || "C").charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#0d2429] truncate">
                {user?.name || citizenName}
              </div>
              <div className="text-[11px] text-[#647478] truncate">
                {user?.role === "officer" ? "Officer Mode" : "Citizen"} •{" "}
                {user?.taluka || "Nanded"}
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* Main Conversation & Composer Column */}
      <div className="flex-1 flex flex-col min-w-0 bg-[#f7f6f1]">
        {/* Slim Chat Top Bar */}
        <div className="px-4 sm:px-6 py-2.5 border-b border-[#dfe3dc]/60 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                title="Open sidebar"
                aria-label="Open sidebar"
                className="p-1.5 rounded-lg border border-[#dfe3dc] bg-white hover:bg-[#edf0e9] text-[#647478] hover:text-[#0d2429] transition"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}
            <span className="text-sm font-semibold text-[#0d2429] tracking-tight">
              Saahayak Assistant
            </span>
          </div>

          <div className="flex items-center gap-2">
            {pendingQueue.length > 0 && (
              <span className="v-chip">
                <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
                <span className="text-[#b45309]">
                  {pendingQueue.length} QUEUED OFFLINE
                </span>
              </span>
            )}

            {selectedTicket && (
              <button
                type="button"
                onClick={startNewChat}
                className="btn-pill btn-ghost px-3 py-1 text-[11px] text-[#28645b]"
              >
                New chat
              </button>
            )}
          </div>
        </div>

        {/* Welcome Centered Layout vs Full-Height Active Conversation */}
        {isWelcomeView ? (
          <div className="flex-1 px-4 sm:px-8 py-8 flex flex-col items-center justify-center">
            <div className="w-full max-w-3xl mx-auto space-y-5">
              {renderNoticeBanners()}

              <div className="text-center space-y-1.5">
                <h3 className="text-2xl sm:text-[32px] font-semibold text-[#0d2429] tracking-tight">
                  How can Saahayak assist today?
                </h3>
                <p className="text-xs sm:text-sm text-[#647478]">
                  Describe your issue in मराठी, हिंदी, or English — attach photos or turn on GPS when needed.
                </p>
              </div>

              {renderComposer(true)}

              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {[
                  "Potholes on main road near bus stand",
                  "माझ्या भागात पाणी येत नाही",
                  "मेरे इलाके में कचरा जमा है",
                ].map((samplePrompt) => (
                  <button
                    key={samplePrompt}
                    type="button"
                    onClick={() => {
                      setInputText(samplePrompt);
                      requestAnimationFrame(() => composerTextareaRef.current?.focus({ preventScroll: true }));
                    }}
                    className="rounded-full border border-[#dfe3dc] bg-white hover:border-[#28645b] hover:bg-[#edf0e9]/50 px-3.5 py-1.5 text-xs text-[#0d2429] transition"
                  >
                    {samplePrompt}
                  </button>
                ))}
              </div>

              {error && (
                <div className="px-3.5 py-2 rounded-xl bg-[#fdeaea] border border-[#f2b8b5] text-xs font-semibold text-[#7f1d1d]">
                  {error}
                </div>
              )}

              {renderPendingIntakeCard()}
              {renderPendingQueueCard()}
            </div>
          </div>
        ) : (
          <>
            {/* Unclipped Wide Conversation & One-View Confirmation Card Flow */}
            <div className="flex-1 px-4 sm:px-6 py-4 bg-[#f7f6f1]">
              <div className="max-w-5xl mx-auto space-y-3.5">

                {/* Ticket Inspection & Per-Complaint Follow-up Chat Mode */}
                {selectedTicket ? (
                  <>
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
                      onSubmitFollowup={handleSubmitFollowupAnswers}
                    />

                    <div className="flex items-center justify-between px-1 pt-1">
                      <span className="v-chip">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                        <span>
                          Complaint Chat Thread • {selectedTicket.ticket_id}
                        </span>
                      </span>
                      <span className="font-mono text-[11px] text-[#647478]">
                        Messages below stay pinned to this complaint
                      </span>
                    </div>

                    {(ticketChats[selectedTicket.ticket_id] || []).map((msg, i) =>
                      renderChatBubble(
                        msg,
                        msg.id || msg.clientTurnId || `${selectedTicket.ticket_id}-${i}`,
                        `${selectedTicket.ticket_id}-${i}`,
                        msg.role === "user" && msg.pendingOffline
                          ? () =>
                              handleUndoPendingTicketMessage(
                                selectedTicket.ticket_id,
                                i
                              )
                          : null
                      )
                    )}

                    {loadingTicketChat && (
                      <div className="flex items-start gap-3">
                        <div className="w-8 h-8 rounded-xl bg-white border border-[#dfe3dc] text-[#28645b] flex items-center justify-center shrink-0">
                          <Bot className="w-4 h-4 animate-pulse" />
                        </div>
                        <div className="card-paper px-4 py-3 font-mono text-xs text-[#647478] animate-pulse">
                          Recording follow-up on {selectedTicket.ticket_id}...
                        </div>
                      </div>
                    )}

                    {renderPendingTicketChatCard()}
                  </>
                ) : (
                  <>
                {/* Chat Message Bubbles */}
                {messages.map((msg, i) =>
                  renderChatBubble(
                    msg,
                    msg.clientTurnId || i,
                    i,
                    msg.role === "user" && !lastSubmittedResult && !submitting
                      ? () => handleUndoUserMessage(i)
                      : null
                  )
                )}

                {loadingDraft && (
                  <div className="flex items-start gap-3">
                    <div className="w-8 h-8 rounded-xl bg-white border border-[#dfe3dc] text-[#28645b] flex items-center justify-center shrink-0">
                      <Bot className="w-4 h-4 animate-pulse" />
                    </div>
                    <div className="card-paper px-4 py-3 font-mono text-xs text-[#647478] animate-pulse">
                      {pendingIntakeTurn?.hadAudioAttachment
                        ? "Fast-transcribing voice recording & extracting structured grievance..."
                        : "Saahayak Intake Agent is analyzing language, category, location, and urgency..."}
                    </div>
                  </div>
                )}

                {/* Inline Pre-Submission Confirmation Card (Compact One-View Layout) */}
                {draft && (() => {
                  const t = getConfirmationLocale(draft.language);
                  const isBilingual = t.key !== "en";
                  const fieldInputClass =
                    "w-full bg-[#f7f6f1] rounded-xl border border-[#dfe3dc] px-3 py-1.5 text-xs text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b]";
                  return (
                    <div className="card-paper border-[#28645b]/35 p-3.5 sm:p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#dfe3dc]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-2 h-2 rounded-full bg-[#28645b] shrink-0" />
                          <h3 className="text-sm sm:text-[15px] font-bold text-[#0d2429] truncate">
                            {t.title}
                          </h3>
                        </div>
                      </div>

                      {Array.isArray(draft.security_flags) && draft.security_flags.length > 0 && (
                        <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#fceee6] border border-[#f2b59b] font-mono text-[11px] text-[#6e3116]">
                          <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-[#c25e31]" />
                          <span className="truncate">
                            <strong>Input Notice:</strong> Non-complaint instruction text was filtered so your grievance stays valid.
                          </span>
                        </div>
                      )}

                      {(draft.sensitive || draft.identity_hiding) && (
                        <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#fdeaea] border border-[#f2b8b5] font-mono text-[11px] text-[#7f1d1d]">
                          <Lock className="w-3.5 h-3.5 shrink-0 text-[#b91c1c]" />
                          <div>
                            <span className="font-semibold">{t.sensitiveTitle}</span>{" "}
                            <span>{t.sensitiveBody}</span>
                          </div>
                        </div>
                      )}

                      {(() => {
                        const cleanTal = String(draft.taluka || "").trim();
                        const cleanLoc = String(draft.location || "").trim();
                        const cleanLnd = String(draft.landmark || draftAnswers?.landmark || "").trim();
                        const liveMissing = [];
                        if (!cleanTal) liveMissing.push(t.missingTaluka);
                        if (!cleanLoc || (cleanTal && cleanLoc.toLowerCase() === cleanTal.toLowerCase())) {
                          liveMissing.push(t.missingLocation);
                        }
                        if (!cleanLnd) liveMissing.push(t.missingLandmark);
                        if (draft.category_id === "C028") liveMissing.push(t.missingCategory);
                        return (
                          liveMissing.length > 0 && (
                            <div className="flex items-start gap-2 px-3 py-1.5 rounded-xl bg-[#fceee6] border border-[#f2b59b] font-mono text-[11px] text-[#6e3116]">
                              <AlertTriangle className="w-3.5 h-3.5 text-[#c25e31] shrink-0 mt-0.5" />
                              <div className="leading-snug">
                                <span className="font-semibold">{t.missingTitle}</span>{" "}
                                <span className="text-[#647478]">{liveMissing.join(" • ")}</span>
                              </div>
                            </div>
                          )
                        );
                      })()}

                      {draftAttachments.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {draftAttachments.map((f, i) => (
                            <span key={i} className="v-chip py-0.5 text-[10px]">
                              <Paperclip className="w-3 h-3 text-[#28645b]" />
                              <span>{f.name}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Compact 3-Column Form Grid */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-3 gap-y-2.5 text-xs items-start">
                        <div className="space-y-1">
                          <div className="min-h-[24px] flex items-center">
                            <label className="block font-mono text-[10.5px] leading-none text-[#647478] truncate">
                              {t.citizenName}
                            </label>
                          </div>
                          <input
                            type="text"
                            value={citizenName}
                            onChange={(e) => setCitizenName(e.target.value)}
                            className={fieldInputClass}
                          />
                        </div>
                        <div className="space-y-1">
                          <div className="min-h-[24px] flex items-center">
                            <label className="block font-mono text-[10.5px] leading-none text-[#647478] truncate">
                              {t.phone}
                            </label>
                          </div>
                          <input
                            type="text"
                            value={citizenContact}
                            onChange={(e) => setCitizenContact(e.target.value)}
                            placeholder="+91-98..."
                            className={`${fieldInputClass} font-mono`}
                          />
                        </div>
                        <div className="space-y-1">
                          <div className="min-h-[24px] flex items-center">
                            <label className="block font-mono text-[10.5px] leading-none text-[#647478] truncate">
                              {t.email}
                            </label>
                          </div>
                          <input
                            type="email"
                            value={citizenEmail}
                            onChange={(e) => setCitizenEmail(e.target.value)}
                            placeholder="citizen@example.com"
                            className={`${fieldInputClass} font-mono`}
                          />
                        </div>

                        {(() => {
                          const catMeta = categories.find((c) => c.category_id === draft.category_id);
                          const catDisplay = catMeta
                            ? `${catMeta.category_id} — ${catMeta.category} (${catMeta.subcategory})`
                            : draft.category_id;
                          return (
                            <div className="space-y-1">
                              <div className="min-h-[24px] flex items-center justify-between gap-2">
                                <label className="block font-mono text-[10.5px] leading-none text-[#647478] truncate">
                                  {t.category}
                                </label>
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#edf0e9] border border-[#dfe3dc] font-mono text-[9.5px] text-[#28645b] shrink-0"
                                  title={t.locked}
                                >
                                  <Lock className="w-2.5 h-2.5" />
                                  <span>{t.locked}</span>
                                </span>
                              </div>
                              <div
                                title={catDisplay}
                                aria-readonly="true"
                                className="w-full bg-[#edf0e9]/65 rounded-xl border border-[#dfe3dc] px-3 py-1.5 text-xs text-[#0d2429] font-medium truncate cursor-not-allowed select-none"
                              >
                                {catDisplay}
                              </div>
                            </div>
                          );
                        })()}
                        {(() => {
                          const urgUpper = String(draft.urgency || "MEDIUM").toUpperCase();
                          const dotColor =
                            urgUpper === "CRITICAL"
                              ? "#b91c1c"
                              : urgUpper === "HIGH"
                              ? "#c25e31"
                              : urgUpper === "MEDIUM"
                              ? "#28645b"
                              : "#647478";
                          return (
                            <div className="space-y-1">
                              <div className="min-h-[24px] flex items-center justify-between gap-2">
                                <label className="block font-mono text-[10.5px] leading-none text-[#647478] truncate">
                                  {t.urgency}
                                </label>
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#edf0e9] border border-[#dfe3dc] font-mono text-[9.5px] text-[#28645b] shrink-0"
                                  title={t.locked}
                                >
                                  <Lock className="w-2.5 h-2.5" />
                                  <span>{t.locked}</span>
                                </span>
                              </div>
                              <div
                                aria-readonly="true"
                                title="Urgency is set automatically based on grievance severity"
                                className="w-full bg-[#edf0e9]/65 rounded-xl border border-[#dfe3dc] px-3 py-1.5 font-mono text-xs text-[#0d2429] flex items-center gap-2 cursor-not-allowed select-none"
                              >
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: dotColor }}
                                />
                                <span className="font-semibold truncate">
                                  {t.urgencyLabels[urgUpper] || urgUpper}
                                </span>
                              </div>
                            </div>
                          );
                        })()}
                        <div className="space-y-1">
                          <div className="min-h-[24px] flex items-center">
                            <label className="block font-mono text-[10.5px] leading-none text-[#647478] truncate">
                              {t.taluka} {!draft.taluka && <span className="text-[#0d2429]">*</span>}
                            </label>
                          </div>
                          <select
                            aria-label={t.taluka}
                            value={draft.taluka || ""}
                            onChange={(e) =>
                              setDraft({ ...draft, taluka: e.target.value })
                            }
                            className={`w-full bg-[#f7f6f1] rounded-xl border px-3 py-1.5 text-xs text-[#0d2429] focus:outline-none focus:border-[#28645b] ${
                              !draft.taluka ? "border-[#c25e31]/60" : "border-[#dfe3dc]"
                            }`}
                          >
                            <option value="" className="bg-[#f7f6f1] text-[#647478]">{t.selectTaluka}</option>
                            {talukas.map((tal) => (
                              <option key={tal} value={tal} className="bg-[#f7f6f1] text-[#0d2429]">
                                {tal}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="sm:col-span-2 lg:col-span-2 space-y-1">
                          <div className="min-h-[24px] flex items-center justify-between gap-2">
                            <label className="block font-mono text-[10.5px] leading-none text-[#647478] truncate">
                              {t.locality} {!String(draft.location || "").trim() && <span className="text-[#0d2429]">*</span>}
                            </label>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {gpsAutoEnabled && deviceLocation.status === "ready" && (
                                <span className="font-mono text-[10px] text-[#15803d] truncate max-w-[200px]">
                                  GPS: {deviceLocation.address || deviceLocation.display_name}
                                </span>
                              )}
                              {gpsAutoEnabled && (
                                <button
                                  type="button"
                                  disabled={deviceLocation.status === "locating"}
                                  onClick={() => captureDeviceLocation({ timeoutMs: 5000 })}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#dfe3dc] bg-[#f7f6f1] hover:border-[#28645b] text-[10px] font-mono text-[#0d2429]"
                                >
                                  <LocateFixed className="w-2.5 h-2.5 text-[#28645b]" />
                                  <span>{deviceLocation.status === "locating" ? t.gpsLocating : t.gpsRefresh}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={handleToggleGps}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-mono ${
                                  gpsAutoEnabled
                                    ? "bg-[#fdeaea] text-[#7f1d1d] border-[#f2b8b5]"
                                    : "bg-[#f7f6f1] text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
                                }`}
                              >
                                <LocateFixed className="w-2.5 h-2.5" />
                                <span>{gpsAutoEnabled ? t.gpsOff : t.gpsOn}</span>
                              </button>
                            </div>
                          </div>
                          <input
                            type="text"
                            value={draft.location || ""}
                            onChange={(e) =>
                              setDraft({ ...draft, location: e.target.value })
                            }
                            placeholder={t.localityPlaceholder}
                            className={`w-full bg-[#f7f6f1] rounded-xl border px-3 py-1.5 text-xs text-[#0d2429] focus:outline-none focus:border-[#28645b] ${
                              !String(draft.location || "").trim() ? "border-[#c25e31]/60" : "border-[#dfe3dc]"
                            }`}
                          />
                          {isBilingual && draft.location_local && (
                            <div className="font-mono text-[10.5px] text-[#28645b] truncate">
                              <strong>{t.localityLocal}:</strong> {draft.location_local}
                            </div>
                          )}
                        </div>

                        <div className="space-y-1">
                          <div className="min-h-[24px] flex items-center">
                            <label className="block font-mono text-[10.5px] leading-none text-[#647478] truncate">
                              {t.landmark} {!String(draft.landmark || "").trim() && <span className="text-[#0d2429]">*</span>}
                            </label>
                          </div>
                          <input
                            type="text"
                            value={draft.landmark || ""}
                            onChange={(e) =>
                              setDraft({ ...draft, landmark: e.target.value })
                            }
                            placeholder={t.landmarkPlaceholder}
                            className={`w-full bg-[#f7f6f1] rounded-xl border px-3 py-1.5 text-xs text-[#0d2429] focus:outline-none focus:border-[#28645b] ${
                              !String(draft.landmark || "").trim() ? "border-[#c25e31]/60" : "border-[#dfe3dc]"
                            }`}
                          />
                          {isBilingual && draft.landmark_local && (
                            <div className="font-mono text-[10.5px] text-[#28645b] truncate">
                              <strong>{t.landmarkLocal}:</strong> {draft.landmark_local}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Summary + Policy Fields + Photo Verification Aligned Side by Side */}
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
                          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-stretch">
                            <div className="lg:col-span-2 flex flex-col gap-2">
                              <div className="space-y-1">
                                <label className="block font-mono text-[10.5px] leading-none text-[#647478]">
                                  {t.summary}
                                </label>
                                <textarea
                                  rows={2}
                                  value={draft.description}
                                  onChange={(e) =>
                                    setDraft({ ...draft, description: e.target.value })
                                  }
                                  className={`${fieldInputClass} no-scrollbar`}
                                />
                              </div>
                              {isBilingual && (draft.description_local || draft.spoken_transcript) && (
                                <div className="rounded-xl border border-[#dfe3dc] bg-[#f7f6f1] px-3 py-1.5 text-[11px] text-[#0d2429] leading-snug">
                                  <span className="font-mono text-[#28645b] font-semibold">{t.summaryLocal}: </span>
                                  <span>{draft.description_local || draft.spoken_transcript}</span>
                                </div>
                              )}
                              {fieldsToShow.length > 0 && (
                                <div className="p-2.5 rounded-xl bg-[#f7f6f1] border border-[#dfe3dc] space-y-1.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#28645b]">
                                      {t.additionalDetails}
                                    </span>
                                    <span className="font-mono text-[10px] text-[#647478]">
                                      {t.additionalDetailsHint}
                                    </span>
                                  </div>
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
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
                              )}
                            </div>

                            <div className="lg:col-span-1 rounded-xl border border-[#dfe3dc] bg-[#f7f6f1] p-3 text-[11px] flex flex-col justify-between gap-2 h-full">
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5 font-medium text-[#0d2429]">
                                  <ImageIcon className="w-3.5 h-3.5 text-[#28645b] shrink-0" />
                                  <span className="truncate">{t.photoTitle}</span>
                                </div>
                                <span className="v-chip py-0.5 text-[9.5px]">
                                  <span
                                    className="w-1.5 h-1.5 rounded-full"
                                    style={{
                                      backgroundColor: isVerified
                                        ? "#15803d"
                                        : imgRequired
                                        ? "#28645b"
                                        : "#b9c6db",
                                    }}
                                  />
                                  <span>
                                    {isVerified
                                      ? t.photoVerified
                                      : imgRequired
                                      ? t.photoRecommended
                                      : t.photoOptional}
                                  </span>
                                </span>
                              </div>

                              {draftImage?.dataUrl ? (
                                <div className="flex items-center gap-2">
                                  <img
                                    src={draftImage.dataUrl}
                                    alt={draftImage.name}
                                    className="w-12 h-12 rounded-lg object-cover border border-[#dfe3dc] shrink-0"
                                  />
                                  <div className="min-w-0 flex-1 font-mono text-[10px]">
                                    <div className="font-semibold text-[#0d2429] truncate">{draftImage.name}</div>
                                    {isVerifying ? (
                                      <div className="text-[#28645b]">{t.photoChecking}</div>
                                    ) : vr ? (
                                      <div style={{ color: vr.verified ? "#15803d" : "#b91c1c" }} className="truncate font-semibold">
                                        {vr.verified
                                          ? `${t.photoMatchLabel} (${((vr.confidence || 0) * 100).toFixed(0)}%)`
                                          : t.photoMismatchLabel}
                                      </div>
                                    ) : null}
                                    {vr?.reason && !isVerifying && (
                                      <div className="text-[#647478] line-clamp-2" title={vr.reason}>{vr.reason}</div>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                <p className="font-mono text-[10.5px] leading-relaxed text-[#647478]">
                                  {imgRequired && expectedHint
                                    ? `${t.photoHintPrefix} ${expectedHint}`
                                    : t.photoAdvisoryNote}
                                </p>
                              )}

                              <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#dfe3dc]/70">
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
                                    className="btn-pill btn-ghost px-2.5 py-1 text-[10.5px] disabled:opacity-50"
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
                                  className="btn-pill btn-dark px-3 py-1.5 text-[10.5px] disabled:opacity-50 ml-auto"
                                >
                                  <ImageIcon className="w-3 h-3" />
                                  <span>
                                    {draftImage ? t.replacePhoto : t.uploadPhoto}
                                  </span>
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#dfe3dc]">
                        <button
                          type="button"
                          disabled={savingDraft}
                          onClick={handleSaveUnfinishedDraft}
                          className="btn-pill btn-ghost px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          <Save className="w-3.5 h-3.5 text-[#28645b]" />
                          <span>{savingDraft ? "Saving..." : "Save Draft to Resume Later"}</span>
                        </button>
                        <div className="flex flex-wrap items-center gap-2 ml-auto">
                          <button
                            type="button"
                            onClick={() => {
                              setDraft(null);
                              setDraftImage(null);
                            }}
                            className="btn-pill btn-ghost px-3.5 py-1.5 text-xs text-[#647478]"
                          >
                            {t.cancel}
                          </button>
                          <button
                            type="button"
                            disabled={submitting || Boolean(draftImage?.verifying)}
                            onClick={handleConfirmSubmit}
                            className="btn-pill btn-dark px-4 py-1.5 text-xs disabled:opacity-50"
                          >
                            {submitting ? (
                              <RefreshCw className="w-3.5 h-3.5 text-[#d8f27b] animate-spin" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 text-[#d8f27b]" />
                            )}
                            <span>
                              {submitting ? t.submitting : t.submit}
                            </span>
                          </button>
                        </div>
                      </div>

                      {submitting && (() => {
                        const pl = getPipelineLocale(draft.language);
                        return (
                          <div className="rounded-2xl border border-[#28645b]/35 bg-[#f7f6f1] p-3 space-y-2">
                            <div className="flex items-center gap-2 text-xs font-bold text-[#0d2429]">
                              <RefreshCw className="w-3.5 h-3.5 text-[#28645b] animate-spin shrink-0" />
                              <span>{pl.submittingTitle}</span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 font-mono text-[11px]">
                              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white border border-[#28645b]/30 text-[#0d2429]">
                                <RefreshCw className="w-3 h-3 text-[#28645b] animate-spin shrink-0" />
                                <span className="truncate">{pl.submittingStep1}</span>
                              </div>
                              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/70 border border-[#dfe3dc] text-[#647478]">
                                <Clock className="w-3 h-3 shrink-0" />
                                <span className="truncate">{pl.submittingStep2}</span>
                              </div>
                              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/70 border border-[#dfe3dc] text-[#647478]">
                                <Clock className="w-3 h-3 shrink-0" />
                                <span className="truncate">{pl.submittingStep3}</span>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  );
                })()}

                {/* Inline Submitted Ticket Result Card */}
                {activeDisplayedTicket && !draft && (
                  <div className="space-y-3">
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
                      onSubmitFollowup={handleSubmitFollowupAnswers}
                      onOpenChat={() => selectComplaintFromHistory(activeDisplayedTicket)}
                    />
                    {submissionProgress &&
                      submissionProgress.ticket_id === activeDisplayedTicket.ticket_id &&
                      Array.isArray(submissionProgress.stages) &&
                      (() => {
                        const pl = getPipelineLocale(activeDisplayedTicket.language);
                        const stages = submissionProgress.stages;
                        const totalCount = submissionProgress.total_count || stages.length || 7;
                        const doneCount = stages.filter((s) => s.status === "completed").length;
                        const pct = Math.round((doneCount / Math.max(1, totalCount)) * 100);
                        const isDone = Boolean(submissionProgress.done);
                        return (
                          <div className="card-paper border-[#28645b]/35 p-4 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                {isDone ? (
                                  <CheckCircle2 className="w-4 h-4 text-[#15803d] shrink-0" />
                                ) : (
                                  <RefreshCw className="w-4 h-4 text-[#28645b] animate-spin shrink-0" />
                                )}
                                <span className="text-xs font-extrabold text-[#0d2429] truncate">
                                  {isDone ? pl.doneHeader : pl.runningHeader}
                                </span>
                              </div>
                              <span
                                className={`v-chip font-mono text-[10.5px] ${
                                  isDone ? "text-[#15803d]" : "text-[#28645b]"
                                }`}
                              >
                                <span
                                  className="w-1.5 h-1.5 rounded-full"
                                  style={{ backgroundColor: isDone ? "#15803d" : "#28645b" }}
                                />
                                <span>
                                  {doneCount}/{totalCount} ({pct}%)
                                </span>
                              </span>
                            </div>

                            <div className="w-full h-1.5 rounded-full bg-[#edf0e9] overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all duration-300"
                                style={{
                                  width: `${Math.max(8, pct)}%`,
                                  backgroundColor: isDone ? "#15803d" : "#28645b",
                                }}
                              />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                              {stages.map((st, idx) => {
                                const isRunning = st.status === "running";
                                const isCompleted = st.status === "completed";
                                const stageTitle = pl.stages[st.key] || st.title || st.key;
                                return (
                                  <div
                                    key={st.key || idx}
                                    className={`flex items-start justify-between gap-2 px-2.5 py-2 rounded-xl border text-[11px] transition ${
                                      isRunning
                                        ? "bg-[#edf6d4]/55 border-[#b9d95e] text-[#0d2429]"
                                        : isCompleted
                                        ? "bg-[#f7f6f1] border-[#dfe3dc] text-[#0d2429]"
                                        : "bg-white/60 border-[#dfe3dc]/70 text-[#647478]"
                                    }`}
                                  >
                                    <div className="flex items-start gap-2 min-w-0">
                                      {isCompleted ? (
                                        <CheckCircle2 className="w-3.5 h-3.5 text-[#15803d] shrink-0 mt-0.5" />
                                      ) : isRunning ? (
                                        <RefreshCw className="w-3.5 h-3.5 text-[#28645b] animate-spin shrink-0 mt-0.5" />
                                      ) : (
                                        <Clock className="w-3.5 h-3.5 text-[#647478]/70 shrink-0 mt-0.5" />
                                      )}
                                      <div className="min-w-0">
                                        <div className="font-semibold leading-tight truncate">
                                          {idx + 1}. {stageTitle}
                                        </div>
                                        {st.detail && (
                                          <div className="font-mono text-[10px] text-[#647478] truncate mt-0.5">
                                            {st.detail}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                    <span className="font-mono text-[10px] shrink-0 text-[#647478]">
                                      {isCompleted
                                        ? st.duration_ms != null && st.duration_ms > 0
                                          ? `${Math.round(st.duration_ms)}ms`
                                          : pl.statusDone
                                        : isRunning
                                        ? pl.statusRunning
                                        : pl.statusPending}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })()}
                    {(ticketChats[activeDisplayedTicket.ticket_id] || []).length > 0 && (
                      <div className="space-y-2.5 pt-1">
                        <div className="flex items-center justify-between px-1">
                          <span className="v-chip">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                            <span>
                              In-App Notifications &amp; Updates • {activeDisplayedTicket.ticket_id}
                            </span>
                          </span>
                        </div>
                        {(ticketChats[activeDisplayedTicket.ticket_id] || []).map((msg, i) =>
                          renderChatBubble(
                            msg,
                            msg.id || msg.clientTurnId || `inline-${activeDisplayedTicket.ticket_id}-${i}`,
                            `inline-${activeDisplayedTicket.ticket_id}-${i}`
                          )
                        )}
                      </div>
                    )}
                  </div>
                )}
              </>
                )}

                {renderNoticeBanners()}
                {renderPendingIntakeCard()}
                {renderPendingQueueCard()}
              </div>
            </div>

            {/* Error Toast */}
            {error && (
              <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 pb-2">
                <div className="px-3.5 py-2 rounded-xl bg-[#fdeaea] border border-[#f2b8b5] text-xs font-semibold text-[#7f1d1d]">
                  {error}
                </div>
              </div>
            )}

            {/* Bottom Pill Composer */}
            <div
              className={
                draft
                  ? "px-4 sm:px-6 pb-4 pt-2 bg-[#f7f6f1]"
                  : "sticky bottom-0 z-20 px-4 sm:px-6 pb-4 pt-2 bg-gradient-to-t from-[#f7f6f1] via-[#f7f6f1] to-[#f7f6f1]/90"
              }
            >
              {renderComposer(false)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function formatCitizenDate(rawIso) {
  if (!rawIso) return "";
  const s = String(rawIso).trim();
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleString(undefined, {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return s.slice(0, 16).replace("T", " ");
}

function TicketSummaryCard({
  ticket,
  metadata,
  disputeTicketId,
  disputeReason,
  disputing,
  confirmingResolution,
  onStartDispute,
  onDisputeReasonChange,
  onSubmitDispute,
  onConfirmResolution,
  onSubmitFollowup,
  onOpenChat,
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
      if (existingAns[m.field_id] !== undefined) {
        initial[m.field_id] = existingAns[m.field_id];
      }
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
    const cleanedAnswers = {};
    Object.entries(followupValues).forEach(([k, v]) => {
      if (v !== undefined && v !== null && String(v).trim() !== "") {
        cleanedAnswers[k] = v;
      }
    });
    try {
      const res = await onSubmitFollowup(ticket.ticket_id, cleanedAnswers);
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
  const rawAttachments = Array.isArray(ticket.attachments) ? ticket.attachments : [];
  const seenAttachmentNames = new Set();
  const uniqueAttachments = rawAttachments.filter((f) => {
    const nm = String(f?.name || "").trim();
    if (!nm || nm === "photo_verification") return false;
    const key = nm.toLowerCase();
    if (seenAttachmentNames.has(key)) return false;
    seenAttachmentNames.add(key);
    return true;
  });
  const canDispute =
    ticket.status !== "DISPUTED_REOPENED" &&
    (["resolved", "closed", "auto_resolved", "not approved", "rejected", "declined"].includes(
      String(ticket.status || "").trim().toLowerCase()
    ) ||
      Boolean(ticket.resolution_text));

  return (
    <div className="card-paper p-5 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="v-chip text-[#28645b]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
            <span>{ticket.ticket_id}</span>
          </span>
          <StatusPill status={ticket.status} />
          {ticket.approval_label && (
            <span className="v-chip">
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  backgroundColor:
                    ticket.approval_status === "NOT_APPROVED"
                      ? "#b91c1c"
                      : ticket.approval_status === "APPROVED"
                        ? "#15803d"
                        : "#b45309",
                }}
              />
              <span>{ticket.approval_label}</span>
            </span>
          )}
        </div>
      </div>

      <p className="text-sm font-medium text-[#0d2429]">
        {ticket.description || ticket.raw_input}
      </p>

      {ticket.identity_hiding && (
        <div className="p-2.5 rounded-xl bg-[#edf0e9] border border-[#28645b]/35 font-mono text-xs text-[#0d2429] flex items-start gap-2">
          <Lock className="w-4 h-4 text-[#28645b] shrink-0 mt-0.5" />
          <span>
            <strong>Identity Protected (Chat-Only Alerts):</strong> Email &amp; SMS alerts are turned off to protect your privacy. All updates and officer replies appear directly in your complaint chat.
          </span>
        </div>
      )}

      {securityFlags.length > 0 && (
        <div className="p-2.5 rounded-xl bg-[#fceee6] border border-[#f2b59b] font-mono text-xs text-[#6e3116] flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 text-[#28645b] shrink-0 mt-0.5" />
          <span>
            <strong>Notice:</strong> Non-complaint instruction phrasing was ignored while keeping your grievance active.
          </span>
        </div>
      )}

      {ticket.citizen_reminder_sent_at && (
        <div className="p-2.5 bg-[#f7f6f1] border border-[#28645b]/40 font-mono text-xs text-[#0d2429]">
          <strong>URGENT FOLLOW-UP NEEDED:</strong> Please provide missing details below — silence will <strong>never</strong> auto-close or mark your complaint resolved.
        </div>
      )}

      {uniqueAttachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {uniqueAttachments.map((f, idx) => (
            <span key={idx} className="v-chip">
              <Paperclip className="w-3 h-3 text-[#28645b]" />
              <span>{f.name}</span>
            </span>
          ))}
        </div>
      )}

      <div className="font-mono text-xs text-[#647478] space-y-1">
        <p>
          <strong className="text-[#0d2429]">Department:</strong> {ticket.department_name || ticket.department_id}
        </p>
        {(ticket.level_deadline_at || ticket.sla_deadline || ticket.sla_days || ticket.created_at) && (
          <p className="text-[11px]">
            {ticket.sla_days ? (
              <>
                <strong className="text-[#0d2429]">Expected Resolution:</strong> {ticket.sla_days} day(s) •{" "}
              </>
            ) : null}
            <strong className="text-[#0d2429]">Submitted:</strong>{" "}
            {formatCitizenDate(ticket.created_at) || "Just now"}
            {(ticket.level_deadline_at || ticket.sla_deadline) ? (
              <>
                {" • "}
                <strong className="text-[#0d2429]">Target Date:</strong>{" "}
                {formatCitizenDate(ticket.level_deadline_at || ticket.sla_deadline)}
              </>
            ) : null}
          </p>
        )}
      </div>

      {/* Follow-up: Request Only Missing / Incomplete Additional Details on Existing Open Ticket */}
      {missingFields.length > 0 && onSubmitFollowup && (
        <form
          onSubmit={handleFollowupSubmit}
          className="p-3.5 bg-[#f7f6f1] border border-[#28645b]/40 space-y-2.5 text-xs"
        >
          <div className="font-mono font-semibold text-[#28645b]">
            ADDITIONAL DETAILS REQUESTED — {ticket.ticket_id}
          </div>
          <p className="font-mono text-[11px] text-[#647478]">
            Please provide the requested information below to update your complaint.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {missingFields.map((mf) => {
              const defObj = fieldDefsMap.get(mf.field_id) || mf;
              const cleanMissingNote = /^missing required field/i.test(String(mf.reason || ""))
                ? "This field is required."
                : mf.reason;
              return (
                <DynamicFieldInput
                  key={mf.field_id}
                  field={{ ...defObj, required: true }}
                  value={followupValues[mf.field_id] ?? ""}
                  missingNote={cleanMissingNote}
                  onChange={(val) =>
                    setFollowupValues((prev) => ({ ...prev, [mf.field_id]: val }))
                  }
                />
              );
            })}
          </div>
          {followupMsg && (
            <div className="font-mono text-[11px] text-[#15803d]">{followupMsg}</div>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingFollowup}
              className="btn-pill btn-dark px-3.5 py-1.5 font-mono text-xs disabled:opacity-50"
            >
              {savingFollowup ? "Updating..." : `Update Missing Fields on ${ticket.ticket_id}`}
            </button>
          </div>
        </form>
      )}

      {/* Extension 03: Linked Department Task Dependencies */}
      {linkedTasks.length > 0 && (
        <div className="p-3 bg-[#f7f6f1] border border-[#dfe3dc] space-y-1.5 text-xs">
          <div className="font-mono font-semibold text-[#0d2429]">
            Linked Tasks ({linkedTasks.filter((t) => t.status === "COMPLETED").length}/{linkedTasks.length} Completed)
          </div>
          <div className="space-y-1">
            {linkedTasks.map((tk) => (
              <div
                key={tk.task_id}
                className="flex items-center justify-between gap-2 font-mono text-[11px] py-1.5 border-b border-[#dfe3dc] last:border-b-0"
              >
                <div className="min-w-0">
                  <span className="text-[#0d2429]">{tk.title}</span>
                  <span className="ml-1.5 text-[#647478]">({tk.owner_department_name})</span>
                </div>
                <StatusPill status={tk.status} />
              </div>
            ))}
          </div>
        </div>
      )}

      {ticket.resolution_text && (
        <div className="p-3 bg-[#f7f6f1] border border-[#15803d]/40 font-mono text-xs text-[#15803d]">
          <strong>RESOLUTION SUMMARY:</strong> {ticket.resolution_text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {ticket.status === "Resolved" && (
          <button
            type="button"
            disabled={confirmingResolution}
            onClick={() => onConfirmResolution(ticket.ticket_id)}
            className="btn-pill btn-dark px-3 py-1.5 font-mono text-xs disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-[#15803d]" />
            <span>{confirmingResolution ? "Confirming..." : "Confirm Resolution"}</span>
          </button>
        )}
        {canDispute && (
          <button
            type="button"
            onClick={() => onStartDispute(ticket.ticket_id)}
            className="btn-pill btn-ghost px-3 py-1.5 font-mono text-xs text-[#0d2429]"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Dispute Resolution</span>
          </button>
        )}
        <button
          type="button"
          onClick={handleToggleTimeline}
          className="btn-pill btn-ghost px-3 py-1.5 font-mono text-xs"
        >
          <History className="w-3.5 h-3.5 text-[#28645b]" />
          <span>{showTimeline ? "Hide History" : "Status History"}</span>
        </button>
        {onOpenChat && (
          <button
            type="button"
            onClick={onOpenChat}
            className="btn-pill btn-dark px-3 py-1.5 font-mono text-xs"
          >
            <Bot className="w-3.5 h-3.5 text-[#d8f27b]" />
            <span>Open Complaint Chat</span>
          </button>
        )}
      </div>

      {showTimeline && (
        <div className="p-3 bg-[#f7f6f1] border border-[#dfe3dc] space-y-2 text-xs">
          <div className="font-mono font-semibold text-[#0d2429]">
            STATUS HISTORY ({ticket.ticket_id})
          </div>
          {loadingTimeline ? (
            <div className="font-mono text-[#647478]">Loading history...</div>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {(timelineData?.audit_timeline || []).map((ev) => (
                <div
                  key={ev.id}
                  className="p-2 bg-white border border-[#dfe3dc] space-y-1 font-mono"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                    <span className="font-bold text-[#28645b]">{ev.action_type}</span>
                    <span className="text-[#647478]">
                      <strong className="text-[#0d2429]">{ev.actor}</strong>
                      {" • "}
                      {formatCitizenDate(ev.timestamp)}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#0d2429]">{ev.reasoning}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {disputeTicketId === ticket.ticket_id && (
        <div className="pt-2 space-y-2 border-t border-[#dfe3dc]">
          <input
            type="text"
            value={disputeReason}
            onChange={(e) => onDisputeReasonChange(e.target.value)}
            placeholder="Why are you disputing this resolution?"
            className="w-full font-mono text-xs border border-[#dfe3dc] px-3 py-2 bg-[#f7f6f1] text-[#0d2429] focus:outline-none focus:border-[#28645b]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => onStartDispute(ticket.ticket_id)}
              className="btn-pill btn-ghost text-xs px-3 py-1.5 text-[#647478]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={disputing || disputeReason.trim().length < 3}
              onClick={() => onSubmitDispute(ticket.ticket_id)}
              className="btn-pill btn-dark text-xs px-3.5 py-1.5 disabled:opacity-50"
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
  const s = String(status || "").toUpperCase();
  let dotColor = "#b45309";
  if (["NOT APPROVED", "REJECTED", "DECLINED", "HUMAN REVIEW", "DISPUTED", "BLOCKED", "FAIL"].some((k) => s.includes(k))) {
    dotColor = "#b91c1c";
  } else if (["APPROVED", "RESOLVED", "CLOSED", "COMPLETED", "PASS", "CONFIRMED"].some((k) => s.includes(k))) {
    dotColor = "#15803d";
  } else if (["IN PROGRESS", "IN_PROGRESS", "READY", "ACTIVE"].some((k) => s.includes(k))) {
    dotColor = "#28645b";
  }
  return (
    <span className="v-chip">
      <span
        className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
        style={{ backgroundColor: dotColor }}
      />
      <span>{status}</span>
    </span>
  );
}
