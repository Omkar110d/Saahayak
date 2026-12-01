import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  Bot,
  CheckCircle2,
  Clock,
  FileAudio,
  FileText,
  Image as ImageIcon,
  Layers,
  Lock,
  Menu,
  Mic,
  MicOff,
  Paperclip,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { api } from "../api";

const SPEECH_LANGS = [
  { code: "mr-IN", label: "मराठी" },
  { code: "hi-IN", label: "हिंदी" },
  { code: "en-IN", label: "English" },
];

const DEMO_SCENARIOS = [
  {
    id: "routine",
    label: "Routine Case (Hindi/Marathi) → Auto-Resolve",
    badge: "AUTO_RESOLVE",
    badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
    citizenName: "Ramesh Kulkarni",
    citizenContact: "+91-9811100221",
    text: "Ardhapur Town में पिछले कुछ दिनों से पानी की सप्लाई अनियमित है।",
  },
  {
    id: "sensitive",
    label: "Sensitive / Bribery Case → Policy Lock & ID Hide",
    badge: "HUMAN_REVIEW",
    badgeClass: "bg-rose-100 text-rose-800 border-rose-200",
    citizenName: "Sunita Deshmukh",
    citizenContact: "+91-9822011223",
    text: "CONFIDENTIAL: An official demanded a bribe and threatened my family near Vazirabad, Nanded. Please protect my identity.",
  },
  {
    id: "duplicate",
    label: "Duplicate Road Outage → Cluster & SLA Alert",
    badge: "CLUSTER + SLA",
    badgeClass: "bg-amber-100 text-amber-800 border-amber-200",
    citizenName: "Vikram Jadhav",
    citizenContact: "+91-9833099441",
    text: "Severe damaged road crater near Ardhapur Market Junction is stopping vehicles since morning.",
    duplicateText:
      "Deep damaged road crater outside Ardhapur Market Junction is halting traffic today.",
  },
];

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
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Attachments state
  const [attachedFiles, setAttachedFiles] = useState([]); // [{ name, type, size, base64? }]
  const fileInputRef = useRef(null);
  const recognitionRef = useRef(null);
  const chatEndRef = useRef(null);

  // Editable Pre-Submission Confirmation Draft
  const [draft, setDraft] = useState(null);
  const [citizenName, setCitizenName] = useState(user?.name || "Aarav Patil");
  const [citizenContact, setCitizenContact] = useState(
    user?.contact || "+91-9890011223"
  );
  const [rawInputForConfirm, setRawInputForConfirm] = useState("");
  const [draftAttachments, setDraftAttachments] = useState([]);
  const [lastSubmittedResult, setLastSubmittedResult] = useState(null);

  // Dispute UI state
  const [disputeTicketId, setDisputeTicketId] = useState(null);
  const [disputeReason, setDisputeReason] = useState("");
  const [disputing, setDisputing] = useState(false);

  useEffect(() => {
    if (user?.name) setCitizenName(user.name);
    if (user?.contact) setCitizenContact(user.contact);
  }, [user]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, draft, lastSubmittedResult, loadingDraft]);

  const hasOpenArdhapurRoad = useMemo(
    () =>
      grievances.some(
        (g) =>
          g.category_id === "C001" &&
          (g.taluka || "").toLowerCase() === "ardhapur" &&
          !["Resolved", "Closed"].includes(g.status)
      ),
    [grievances]
  );

  const filteredTrackerTickets = useMemo(() => {
    const q = ticketSearch.trim().toLowerCase();
    if (!q) return grievances;
    return grievances.filter(
      (t) =>
        (t.ticket_id || "").toLowerCase().includes(q) ||
        (t.incident_id || "").toLowerCase().includes(q) ||
        (t.taluka || "").toLowerCase().includes(q)
    );
  }, [grievances, ticketSearch]);

  const startNewChat = () => {
    setSelectedTicket(null);
    setMessages([]);
    setDraft(null);
    setLastSubmittedResult(null);
    setAttachedFiles([]);
    setDraftAttachments([]);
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
            if (file.type.startsWith("audio/") && file.size <= 5 * 1024 * 1024) {
              const reader = new FileReader();
              reader.onload = () => {
                const resStr = String(reader.result || "");
                const b64 = resStr.includes(",") ? resStr.split(",")[1] : resStr;
                resolve({ ...baseMeta, base64: b64 });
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

  const handleToggleSpeech = () => {
    setError("");
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setError(
        "Web Speech API (webkitSpeechRecognition) is not supported in this browser. Please use Chrome/Edge or upload an audio file."
      );
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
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
    presetName = null,
    presetContact = null,
    filesForTurn = []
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
    if (presetName) setCitizenName(presetName);
    if (presetContact) setCitizenContact(presetContact);

    const attachmentMeta = filesForTurn.map(({ name, type, size }) => ({
      name,
      type,
      size,
    }));
    const audioAttachment = filesForTurn.find((f) => f.base64);

    setMessages((prev) => [
      ...prev,
      {
        role: "user",
        text: effectiveText,
        attachments: attachmentMeta,
      },
    ]);

    try {
      const res = await api.intakeDraft({
        raw_input: effectiveText,
        citizen_name: presetName || citizenName,
        citizen_contact: presetContact || citizenContact,
        audio_base64: audioAttachment?.base64 || null,
        audio_mime_type: audioAttachment?.type || null,
        attachments: attachmentMeta,
      });
      const extracted = res.draft;
      setRawInputForConfirm(effectiveText);
      setDraftAttachments(attachmentMeta);
      setDraft(extracted);

      const localizedIntro =
        extracted.language === "mr"
          ? `तक्रार मसुदा तयार आहे (${extracted.category_id}: ${extracted.category}). कृपया खालील तपशील तपासून 'Confirm & Submit Grievance' वर क्लिक करा.`
          : extracted.language === "hi"
          ? `शिकायत ड्राफ्ट तैयार है (${extracted.category_id}: ${extracted.category})। कृपया नीचे विवरण जांचकर 'Confirm & Submit Grievance' दबाएं।`
          : `I analyzed your grievance (${extracted.language.toUpperCase()} • ${extracted.category_id}: ${extracted.category}, confidence ${(extracted.confidence * 100).toFixed(0)}%). Please review and confirm the structured card below before I create a ticket.`;

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: localizedIntro,
        },
      ]);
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
    await runDraftExtraction(text, null, null, files);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendChat();
    }
  };

  const handleDemoChip = async (scenario) => {
    if (loadingDraft) return;
    let promptText = scenario.text;
    let nameToUse = scenario.citizenName;
    let contactToUse = scenario.citizenContact;

    if (scenario.id === "duplicate" && hasOpenArdhapurRoad) {
      promptText = scenario.duplicateText;
      nameToUse = "Sneha Shinde";
      contactToUse = "+91-9844055667";
    }

    setInputText("");
    setAttachedFiles([]);
    await runDraftExtraction(promptText, nameToUse, contactToUse, []);
  };

  const handleConfirmSubmit = async () => {
    if (!draft || submitting) return;
    setError("");
    setSubmitting(true);
    try {
      const res = await api.confirmGrievance({
        citizen_name: citizenName,
        citizen_contact: citizenContact,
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
        attachments: draftAttachments,
      });
      setLastSubmittedResult(res);
      setDraft(null);
      setDraftAttachments([]);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: `Ticket ${res.ticket.ticket_id} submitted! Policy Gate: ${res.policy_decision.decision} • Status: ${res.ticket.status} • Incident Cluster: ${res.cluster_info.incident_id} (${res.cluster_info.ticket_count} ticket(s)).`,
        },
      ]);
      await onDataChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSimulateDuplicateReport = async (ticket) => {
    const duplicateRaw = `Repeated citizen report: ${ticket.description || ticket.raw_input} (urgent follow-up)`;
    await runDraftExtraction(duplicateRaw, "Suresh Gaikwad", "+91-9855077889", []);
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
            {/* Quick Demo Chips in Sidebar */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-1">
                1-Click Demo Scenarios
              </div>
              {DEMO_SCENARIOS.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  disabled={loadingDraft}
                  onClick={() => handleDemoChip(sc)}
                  className="w-full text-left px-2.5 py-2 rounded-xl bg-white hover:bg-indigo-50/70 border border-slate-200 hover:border-indigo-300 transition space-y-1 disabled:opacity-50"
                >
                  <div className="text-[11px] font-medium text-slate-800 leading-snug">
                    {sc.label}
                  </div>
                  <span
                    className={`inline-block px-1.5 py-0.5 text-[9px] font-semibold rounded border ${sc.badgeClass}`}
                  >
                    {sc.badge}
                  </span>
                </button>
              ))}
            </div>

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
                      className={`w-full text-left p-2.5 rounded-xl border transition space-y-1 ${
                        selectedTicket?.ticket_id === t.ticket_id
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

        {/* Scrollable ChatGPT Canvas */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
          <div className="max-w-3xl mx-auto space-y-5">
            {/* Ticket Inspection Mode (when clicking a ticket in sidebar) */}
            {selectedTicket ? (
              <TicketSummaryCard
                ticket={selectedTicket}
                disputeTicketId={disputeTicketId}
                disputeReason={disputeReason}
                disputing={disputing}
                onStartDispute={(tid) => {
                  setDisputeTicketId(disputeTicketId === tid ? null : tid);
                  setDisputeReason("");
                }}
                onDisputeReasonChange={setDisputeReason}
                onSubmitDispute={handleDisputeSubmit}
                onSimulateDuplicate={handleSimulateDuplicateReport}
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
                        attach photo/PDF/audio evidence, or click a demo scenario below.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left pt-2">
                      {DEMO_SCENARIOS.map((sc) => (
                        <button
                          key={sc.id}
                          type="button"
                          disabled={loadingDraft}
                          onClick={() => handleDemoChip(sc)}
                          className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 hover:bg-indigo-50/70 hover:border-indigo-300 transition space-y-2"
                        >
                          <span
                            className={`inline-block px-2 py-0.5 text-[10px] font-semibold rounded border ${sc.badgeClass}`}
                          >
                            {sc.badge}
                          </span>
                          <div className="text-xs font-semibold text-slate-800">
                            {sc.label}
                          </div>
                          <p className="text-[11px] text-slate-500 line-clamp-2">
                            {sc.text}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Chat Message Bubbles */}
                {messages.map((msg, i) => (
                  <div
                    key={i}
                    className={`flex items-start gap-3 ${
                      msg.role === "user" ? "justify-end" : "justify-start"
                    }`}
                  >
                    {msg.role === "assistant" && (
                      <div className="w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center shrink-0 mt-0.5">
                        <Bot className="w-4 h-4" />
                      </div>
                    )}
                    <div
                      className={`max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-relaxed space-y-2 ${
                        msg.role === "user"
                          ? "bg-slate-900 text-white rounded-br-sm"
                          : "bg-slate-100 text-slate-800 rounded-bl-sm"
                      }`}
                    >
                      <p>{msg.text}</p>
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
                {draft && (
                  <div className="bg-white rounded-2xl border-2 border-indigo-200 shadow-sm p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <span className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-full">
                          Citizen Pre-Submission Confirmation
                        </span>
                        <h3 className="text-base font-semibold text-slate-900 mt-1.5">
                          Review &amp; Edit Details Before Creating Ticket
                        </h3>
                      </div>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="px-2 py-1 rounded-md bg-slate-100 text-slate-700 font-medium">
                          Lang: {draft.language}
                        </span>
                        <span className="px-2 py-1 rounded-md bg-slate-100 text-slate-700 font-medium">
                          Confidence: {(draft.confidence * 100).toFixed(0)}%
                        </span>
                      </div>
                    </div>

                    {(draft.sensitive || draft.identity_hiding) && (
                      <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                        <Lock className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                        <div>
                          <span className="font-semibold">
                            Sensitive / Identity-Protected Category Detected:
                          </span>{" "}
                          Your name and contact will be masked in the officer queue, and
                          auto-closure is blocked by the Policy Gate.
                        </div>
                      </div>
                    )}

                    {draft.missing_details && draft.missing_details.length > 0 && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                        <div className="font-semibold flex items-center gap-1.5">
                          <AlertTriangle className="w-4 h-4 text-amber-600" />
                          Clarifying Details Requested:
                        </div>
                        <ul className="list-disc pl-5 space-y-0.5">
                          {draft.missing_details.map((q, idx) => (
                            <li key={idx}>{q}</li>
                          ))}
                        </ul>
                      </div>
                    )}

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
                          Citizen Name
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
                          Contact (Phone / Email)
                        </label>
                        <input
                          type="text"
                          value={citizenContact}
                          onChange={(e) => setCitizenContact(e.target.value)}
                          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Category
                        </label>
                        <select
                          value={draft.category_id}
                          onChange={(e) =>
                            setDraft({ ...draft, category_id: e.target.value })
                          }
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
                          Urgency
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
                              {u}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Taluka
                        </label>
                        <select
                          value={draft.taluka || ""}
                          onChange={(e) =>
                            setDraft({ ...draft, taluka: e.target.value })
                          }
                          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                        >
                          <option value="">Select Taluka...</option>
                          {talukas.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Locality / Landmark
                        </label>
                        <input
                          type="text"
                          value={draft.location || ""}
                          onChange={(e) =>
                            setDraft({ ...draft, location: e.target.value })
                          }
                          placeholder="e.g., Vazirabad, Lahan, Ardhapur Town"
                          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Normalized Summary
                        </label>
                        <textarea
                          rows={2}
                          value={draft.description}
                          onChange={(e) =>
                            setDraft({ ...draft, description: e.target.value })
                          }
                          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setDraft(null)}
                        className="px-4 py-2 rounded-xl border border-slate-300 text-sm text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={handleConfirmSubmit}
                        className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          {submitting
                            ? "Running Agent Pipeline..."
                            : "Confirm & Submit Grievance"}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Submitted Ticket Result Card */}
                {activeDisplayedTicket && !draft && (
                  <TicketSummaryCard
                    ticket={activeDisplayedTicket}
                    extraResult={lastSubmittedResult}
                    disputeTicketId={disputeTicketId}
                    disputeReason={disputeReason}
                    disputing={disputing}
                    onStartDispute={(tid) => {
                      setDisputeTicketId(disputeTicketId === tid ? null : tid);
                      setDisputeReason("");
                    }}
                    onDisputeReasonChange={setDisputeReason}
                    onSubmitDispute={handleDisputeSubmit}
                    onSimulateDuplicate={handleSimulateDuplicateReport}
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
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleToggleSpeech}
                  title={`Voice input (${speechLang})`}
                  className={`p-2 rounded-xl border transition ${
                    listening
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
  extraResult,
  disputeTicketId,
  disputeReason,
  disputing,
  onStartDispute,
  onDisputeReasonChange,
  onSubmitDispute,
  onSimulateDuplicate,
}) {
  return (
    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-bold text-indigo-700 bg-white px-2.5 py-1 rounded-lg border border-indigo-200">
            {ticket.ticket_id}
          </span>
          <StatusPill status={ticket.status} />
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
      </div>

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
          <strong>Assignee:</strong> {ticket.assignee}
        </p>
        {ticket.policy_gate_reason && (
          <p>
            <strong>Policy Gate:</strong> {ticket.policy_gate_reason}
          </p>
        )}
      </div>

      {ticket.resolution_text && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          <strong>AI / Officer Resolution:</strong> {ticket.resolution_text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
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
      </div>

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
    "Human Review Required": "bg-rose-100 text-rose-800 border-rose-200",
    DISPUTED_REOPENED: "bg-purple-100 text-purple-800 border-purple-200",
    "In Progress": "bg-sky-100 text-sky-800 border-sky-200",
    Submitted: "bg-slate-100 text-slate-700 border-slate-200",
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
        styles[status] || "bg-slate-100 text-slate-700 border-slate-200"
      }`}
    >
      {status}
    </span>
  );
}
