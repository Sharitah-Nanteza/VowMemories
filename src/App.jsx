import { useState, useEffect, useRef } from "react";
import { QRCodeSVG } from "qrcode.react";
import { supabase } from "./supabaseClient";
import {
  transcribeVoiceBlob,
  generateCelebrationSummary,
} from "./geminiService";
import "./App.css";

const MC_PIN = import.meta.env.VITE_MC_PIN || "1234";
const COUPLE_PIN = import.meta.env.VITE_COUPLE_PIN || "2026";
const BAGGA_API_URL = (
  import.meta.env.VITE_BAGGA_API_URL || "http://127.0.0.1:5000"
).replace(/\/+$/, "");

const GUEST_LANGUAGES = [
  { code: "lg", label: "Luganda" },
  { code: "nyn", label: "Runyankole" },
  { code: "xog", label: "Lusoga" },
  { code: "ach", label: "Acholi" },
  { code: "sw", label: "Kiswahili" },
  { code: "fr", label: "French" },
  { code: "en", label: "English" },
];

const LANG_BADGE = {
  lg: "Luganda",
  nyn: "Runyankole",
  xog: "Lusoga",
  ach: "Acholi",
  sw: "Kiswahili",
  fr: "French",
  en: "English",
};

const MANAGER_UI_TEXT = {
  en: {
    eyebrow: "BAGGA EVENT COMMAND CENTER",
    title: "Bagga Organizer & MC Console",
    subtitle:
      "Moderate live wishes, monitor Venue Health, triage private & USSD notes, send SMS replies or broadcasts, share photos, or export the Post-Event PDF Report.",
    lockBtn: "Lock Console",
    pdfBtn: "Export Post-Event Report (PDF)",
    pendingMetric: "Wishes Awaiting Approval",
    liveMetric: "Live on Screen",
    healthMetric: "Venue Health Index",
    audienceMetric: "Captured Audience",
    tabWishes: "Guest Wishes",
    tabPulse: "Triage & Whispers",
    tabAudience: "Audience & SMS",
    tabPhotos: "Event Photos",
    tabQr: "Guest QR Code",
    langLabel: "Dashboard Language:",
  },
  lg: {
    eyebrow: "EKITONGOLE KY'EMIKOLO KYA BAGGA",
    title: "Akaboozi k'Abateesiteesi n'aba MC aba Bagga",
    subtitle:
      "Kkiriza obubaka obulabika ku lutimbe, genda mu maaso n'obulamu bw'ekifo, tunula mu bubaka obw'ekyama, sindika SMS, era fulumya alipoota ya PDF.",
    lockBtn: "Siba Akaboozi",
    pdfBtn: "Fulumya Alipoota (PDF)",
    pendingMetric: "Obubaka obulinda okukkirizibwa",
    liveMetric: "Obuli ku lutimbe",
    healthMetric: "Obulamu bw'Ekifo (Health)",
    audienceMetric: "Abagenyi abawandiikiddwa",
    tabWishes: "Obubaka bw'Abagenyi",
    tabPulse: "Okulondoola n'Obw'ekyama",
    tabAudience: "Abagenyi ne SMS",
    tabPhotos: "Ebifaananyi by'Omukolo",
    tabQr: "Kaadi ya QR",
    langLabel: "Olulimi lw'Akaboozi:",
  },
  sw: {
    eyebrow: "KITUO CHA UONGOZI WA MATUKIO CHA BAGGA",
    title: "Dashibodi ya Waandaaji na MC ya Bagga",
    subtitle:
      "Idhinisha jumbe za moja kwa moja, fuatilia Afya ya Ukumbi, dhibiti jumbe za siri na USSD, tuma SMS, shiriki picha, au pakua Ripoti ya PDF.",
    lockBtn: "Funga Dashibodi",
    pdfBtn: "Ripoti ya Baada ya Tukio (PDF)",
    pendingMetric: "Jumbe Zinazosubiri",
    liveMetric: "Ziko Moja kwa Moja",
    healthMetric: "Kielezo cha Afya ya Ukumbi",
    audienceMetric: "Walionaswa Kwenye Orodha",
    tabWishes: "Jumbe za Wageni",
    tabPulse: "Uchambuzi na Jumbe za Siri",
    tabAudience: "Waliohudhuria na SMS",
    tabPhotos: "Picha za Tukio",
    tabQr: "Msimbo wa QR",
    langLabel: "Lugha ya Dashibodi:",
  },
};

function extractStoragePath(audioUrl) {
  if (!audioUrl) return null;
  const marker = "/object/public/voice-wishes/";
  const idx = audioUrl.indexOf(marker);
  if (idx === -1) return null;
  return decodeURIComponent(audioUrl.slice(idx + marker.length).split("?")[0]);
}

function parseLanguagePrefix(rawText) {
  if (!rawText) return { lang: "en", body: "" };
  const match = rawText.match(/^\[(lg|nyn|xog|ach|sw|fr|en)\]\s*([\s\S]*)$/i);
  if (match) {
    return { lang: match[1].toLowerCase(), body: match[2] };
  }
  return { lang: "en", body: rawText };
}

function normalizeHttpUrl(rawUrl) {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function isHighUrgency(item) {
  if (!item) return false;
  if (item.is_urgent === true) return true;
  return String(item.urgency || "").toUpperCase() === "HIGH";
}

function App() {
  const path = window.location.pathname;
  const isMC = path === "/mc";
  const isKeepsake = path === "/keepsake";

  const urlParams = new URLSearchParams(window.location.search);
  const initialLangParam = urlParams.get("lang");
  const initialTableParam = urlParams.get("table") || "";
  const validInitialLang = GUEST_LANGUAGES.some(
    (l) => l.code === initialLangParam
  )
    ? initialLangParam
    : "lg";

  const [mcUnlocked, setMcUnlocked] = useState(
    () => sessionStorage.getItem("vm_mc_unlocked") === "true"
  );
  const [coupleUnlocked, setCoupleUnlocked] = useState(
    () => sessionStorage.getItem("vm_couple_unlocked") === "true"
  );
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState("");

  const [managerLang, setManagerLang] = useState(() => {
    const saved = localStorage.getItem("bagga_manager_lang");
    return saved && MANAGER_UI_TEXT[saved] ? saved : "en";
  });

  const [guestLanguage, setGuestLanguage] = useState(validInitialLang);
  const [submissionMode, setSubmissionMode] = useState("wish");
  const [wishType, setWishType] = useState("text");

  const [guestName, setGuestName] = useState("");
  const [message, setMessage] = useState("");
  const [showPreview, setShowPreview] = useState(false);

  const [feedbackCategory, setFeedbackCategory] = useState("Comfort & Seating");
  const [tableZone, setTableZone] = useState(initialTableParam);
  const [feedbackNote, setFeedbackNote] = useState("");
  const [feedbackInputType, setFeedbackInputType] = useState("text");
  const [isUrgent, setIsUrgent] = useState(false);

  const [recordingTarget, setRecordingTarget] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [audioBlob, setAudioBlob] = useState(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState("");
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const recordTimerRef = useRef(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStatusText, setSubmitStatusText] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  const [wishes, setWishes] = useState([]);
  const [feedbackList, setFeedbackList] = useState([]);
  const [audienceList, setAudienceList] = useState([]);
  const [showAllAudience, setShowAllAudience] = useState(false);
  const [showAllFeedback, setShowAllFeedback] = useState(true);

  // SMS Reply & Broadcast state (connected to Flask backend)
  const [broadcastMessage, setBroadcastMessage] = useState(
    "Thank you for joining us today! Enjoy the celebration."
  );
  const [isSendingBroadcast, setIsSendingBroadcast] = useState(false);
  const [smsStatusMessage, setSmsStatusMessage] = useState("");
  const [replyDrafts, setReplyDrafts] = useState({});
  const [sendingReplyPhone, setSendingReplyPhone] = useState("");

  // Photographer & Event Gallery state
  const [galleryUrl, setGalleryUrl] = useState("");
  const [galleryInput, setGalleryInput] = useState("");
  const [showPhotoQrOnScreen, setShowPhotoQrOnScreen] = useState(false);
  const [isSavingGallery, setIsSavingGallery] = useState(false);
  const [galleryStatusMessage, setGalleryStatusMessage] = useState("");
  const [galleryCopied, setGalleryCopied] = useState(false);

  const [aiStory, setAiStory] = useState("");
  const [isGeneratingStory, setIsGeneratingStory] = useState(false);

  // MC Slideshow & Audio Playback state
  const [currentWishIndex, setCurrentWishIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [selectedTheme, setSelectedTheme] = useState("classic");
  const [mcTab, setMcTab] = useState("wishes"); // "wishes" | "pulse" | "audience" | "photos" | "qr"
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const slideshowAudioRef = useRef(null);
  const audioEndTimeoutRef = useRef(null);

  // QR Code Generator state
  const [qrEventTitle, setQrEventTitle] = useState("Bagga Celebration");
  const [qrTableLabel, setQrTableLabel] = useState("");
  const [qrDefaultLang, setQrDefaultLang] = useState("lg");
  const [qrCopied, setQrCopied] = useState(false);

  const ui = MANAGER_UI_TEXT[managerLang] || MANAGER_UI_TEXT.en;

  const approvedWishes = wishes.filter((w) => w.approved === true);
  const pendingWishes = wishes.filter((w) => w.approved !== true);
  const unresolvedFeedback = feedbackList.filter((f) => !f.resolved);
  const highUrgencyUnresolved = unresolvedFeedback.filter(isHighUrgency);
  const activeGalleryUrl = normalizeHttpUrl(galleryUrl);

  const venueHealthIndex = (() => {
    if (feedbackList.length === 0) return 100;
    const penalty =
      unresolvedFeedback.length * 6 + highUrgencyUnresolved.length * 10;
    return Math.max(20, Math.min(100, 100 - penalty));
  })();

  const displayedFeedback = showAllFeedback
    ? feedbackList
    : feedbackList.slice(0, 5);

  const displayedAudience = showAllAudience
    ? audienceList
    : audienceList.slice(0, 6);

  const currentWish =
    approvedWishes.length > 0
      ? approvedWishes[currentWishIndex % approvedWishes.length]
      : null;

  const isCurrentSlideAudio = Boolean(
    currentWish && currentWish.wish_type === "audio" && currentWish.audio_url
  );

  const generatedQrUrl = (() => {
    const base = `${window.location.origin}/`;
    const params = new URLSearchParams();
    if (qrDefaultLang) params.set("lang", qrDefaultLang);
    if (qrTableLabel.trim()) params.set("table", qrTableLabel.trim());
    const query = params.toString();
    return `${base}${query ? `?${query}` : ""}#send-wish`;
  })();

  function handleManagerLanguageChange(nextLang) {
    setManagerLang(nextLang);
    localStorage.setItem("bagga_manager_lang", nextLang);
  }

  function handleOpenPdfReport() {
    window.open(`${BAGGA_API_URL}/report/pdf`, "_blank", "noopener,noreferrer");
  }

  async function handleSendDirectReply(phoneNumber) {
    const cleanPhone = (phoneNumber || "").trim();
    const text = (replyDrafts[cleanPhone] || "").trim();
    if (!cleanPhone || !text) {
      window.alert("Type a reply message before sending SMS.");
      return;
    }

    setSendingReplyPhone(cleanPhone);
    setSmsStatusMessage("");
    try {
      const res = await fetch(`${BAGGA_API_URL}/api/organizer/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone_number: cleanPhone, message: text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send SMS reply");

      setReplyDrafts((prev) => ({ ...prev, [cleanPhone]: "" }));
      setSmsStatusMessage(
        `Reply sent to ${cleanPhone} (${data.mode || "ok"}).`
      );
    } catch (err) {
      window.alert(
        err?.message ||
          "Could not reach Flask backend on 127.0.0.1:5000. Ensure python app.py is running."
      );
    } finally {
      setSendingReplyPhone("");
    }
  }

  async function handleSendBroadcast(event) {
    event.preventDefault();
    const text = (broadcastMessage || "").trim();
    if (!text) {
      window.alert("Enter a broadcast message first.");
      return;
    }

    setIsSendingBroadcast(true);
    setSmsStatusMessage("");
    try {
      const res = await fetch(`${BAGGA_API_URL}/api/organizer/thankyou`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Broadcast failed");

      setSmsStatusMessage(
        `Broadcast dispatched (${data.mode || "ok"}) to ${data.count ?? audienceList.length} captured number(s).`
      );
    } catch (err) {
      window.alert(
        err?.message ||
          "Could not reach Flask backend on 127.0.0.1:5000. Ensure python app.py is running."
      );
    } finally {
      setIsSendingBroadcast(false);
    }
  }

  function handleCopyQrLink() {
    navigator.clipboard?.writeText(generatedQrUrl);
    setQrCopied(true);
    setTimeout(() => setQrCopied(false), 2500);
  }

  function handleCopyGalleryLink() {
    if (!activeGalleryUrl) return;
    navigator.clipboard?.writeText(activeGalleryUrl);
    setGalleryCopied(true);
    setTimeout(() => setGalleryCopied(false), 2500);
  }

  function handleUnlock(event, role) {
    event.preventDefault();
    const expected = role === "mc" ? MC_PIN : COUPLE_PIN;
    if (pinInput.trim() === expected) {
      if (role === "mc") {
        setMcUnlocked(true);
        sessionStorage.setItem("vm_mc_unlocked", "true");
      } else {
        setCoupleUnlocked(true);
        sessionStorage.setItem("vm_couple_unlocked", "true");
      }
      setPinInput("");
      setPinError("");
    } else {
      setPinError("Incorrect PIN. Please try again.");
    }
  }

  function handleLock(role) {
    if (role === "mc") {
      setMcUnlocked(false);
      sessionStorage.removeItem("vm_mc_unlocked");
    } else {
      setCoupleUnlocked(false);
      sessionStorage.removeItem("vm_couple_unlocked");
    }
    setPinInput("");
    setPinError("");
  }

  async function fetchAll() {
    const { data: wishData } = await supabase
      .from("wishes")
      .select("*")
      .order("created_at", { ascending: false });
    if (wishData) setWishes(wishData);

    const { data: fbData } = await supabase
      .from("event_feedback")
      .select("*")
      .order("created_at", { ascending: false });
    if (fbData) setFeedbackList(fbData);

    const { data: audData } = await supabase
      .from("audience_members")
      .select("*")
      .order("last_seen_at", { ascending: false });
    if (audData) setAudienceList(audData);

    const { data: settingsData } = await supabase
      .from("event_settings")
      .select("event_name, gallery_url")
      .eq("id", 1)
      .maybeSingle();
    if (settingsData) {
      if (settingsData.event_name) {
        setQrEventTitle(settingsData.event_name);
      }
      const savedUrl = settingsData.gallery_url || "";
      setGalleryUrl(savedUrl);
      setGalleryInput((prev) => (prev ? prev : savedUrl));
    }
  }

  async function handleSaveGalleryLink(event) {
    event.preventDefault();
    const cleanedUrl = normalizeHttpUrl(galleryInput);

    if (cleanedUrl) {
      try {
        new URL(cleanedUrl);
      } catch {
        window.alert(
          "Please enter a valid photo album link (e.g., https://photos.app.goo.gl/...)."
        );
        return;
      }
    }

    setIsSavingGallery(true);
    setGalleryStatusMessage("");
    try {
      const { error } = await supabase.from("event_settings").upsert(
        {
          id: 1,
          gallery_url: cleanedUrl,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "id" }
      );
      if (error) throw error;

      setGalleryUrl(cleanedUrl);
      setGalleryInput(cleanedUrl);
      if (!cleanedUrl) setShowPhotoQrOnScreen(false);
      setGalleryStatusMessage(
        cleanedUrl
          ? "Photographer photo link is now live for guests and hosts!"
          : "Photo gallery link cleared."
      );
      await fetchAll();
    } catch (err) {
      console.error("Save gallery link failed:", err);
      window.alert(
        err?.message ||
          "Could not save photo link. Make sure the event_settings table is created in Supabase."
      );
    } finally {
      setIsSavingGallery(false);
    }
  }

  useEffect(() => {
    fetchAll();

    const channel = supabase
      .channel("bagga-live")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "wishes" },
        () => fetchAll()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "event_feedback" },
        () => fetchAll()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "audience_members" },
        () => fetchAll()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "event_settings" },
        () => fetchAll()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  function clearAudio() {
    if (audioPreviewUrl) {
      URL.revokeObjectURL(audioPreviewUrl);
    }
    setAudioBlob(null);
    setAudioPreviewUrl("");
    setRecordingSeconds(0);
    setRecordingTarget(null);
  }

  function stopRecording() {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      clearInterval(recordTimerRef.current);
    }
  }

  async function startRecording(target) {
    try {
      clearAudio();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      setRecordingTarget(target);

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const type = recorder.mimeType || "audio/webm";
        const blob = new Blob(audioChunksRef.current, { type });
        setAudioBlob(blob);
        setAudioPreviewUrl(URL.createObjectURL(blob));
        stream.getTracks().forEach((track) => track.stop());
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      setSuccessMessage("");

      recordTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => {
          if (prev >= 59) {
            stopRecording();
            return 60;
          }
          return prev + 1;
        });
      }, 1000);
    } catch (err) {
      console.error(err);
      window.alert(
        "Microphone access was blocked or unavailable. Please allow microphone permissions or type your note."
      );
    }
  }

  async function uploadVoiceBlob(blob) {
    const ext = blob.type.includes("mp4") ? "mp4" : "webm";
    const fileName = `voice-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 7)}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from("voice-wishes")
      .upload(fileName, blob, { contentType: blob.type || "audio/webm" });

    if (uploadError) throw uploadError;

    const { data: urlData } = supabase.storage
      .from("voice-wishes")
      .getPublicUrl(fileName);

    return urlData.publicUrl;
  }

  function handlePreview() {
    if (!guestName.trim()) {
      window.alert("Please enter your name.");
      return;
    }
    if (wishType === "text" && !message.trim()) {
      window.alert("Please write your message.");
      return;
    }
    if (wishType === "audio" && !audioBlob) {
      window.alert("Please record a voice note first.");
      return;
    }
    setSuccessMessage("");
    setShowPreview(true);
  }

  async function handleSubmitWish(event) {
    event.preventDefault();
    if (!showPreview) {
      handlePreview();
      return;
    }

    setIsSubmitting(true);
    try {
      let uploadedAudioUrl = null;
      let textContent = message.trim();

      if (wishType === "audio" && audioBlob) {
        setSubmitStatusText("Uploading & converting speech to text...");
        const url = await uploadVoiceBlob(audioBlob);
        uploadedAudioUrl = url;

        let transcript = "";
        try {
          transcript = await transcribeVoiceBlob(
            audioBlob,
            "wish",
            guestLanguage
          );
        } catch (sttErr) {
          console.warn("Speech-to-text skipped:", sttErr);
        }

        if (transcript && textContent) {
          textContent = `${textContent} — ${transcript}`;
        } else if (transcript) {
          textContent = transcript;
        } else if (!textContent) {
          textContent = `Voice memory (${recordingSeconds}s)`;
        }
      } else {
        setSubmitStatusText("Sending wish...");
      }

      const storedMessage = `[${guestLanguage}] ${textContent}`;

      const { error: insertError } = await supabase.from("wishes").insert([
        {
          guest_name: guestName.trim(),
          wish_type: wishType,
          message: storedMessage,
          audio_url: uploadedAudioUrl,
          approved: false,
        },
      ]);

      if (insertError) throw insertError;

      setGuestName("");
      setMessage("");
      clearAudio();
      setShowPreview(false);
      setSuccessMessage(
        "Your wish has been sent to the Bagga event team for review. Thank you for celebrating with us!"
      );
      await fetchAll();
    } catch (error) {
      console.error("Submit wish failed:", error);
      window.alert(
        error?.message ||
          "Could not send wish. Check your connection and try again."
      );
    } finally {
      setIsSubmitting(false);
      setSubmitStatusText("");
    }
  }

  async function handleSubmitFeedback(event) {
    event.preventDefault();

    if (feedbackInputType === "text" && !feedbackNote.trim()) {
      window.alert("Please share a brief note for the organizers.");
      return;
    }
    if (feedbackInputType === "audio" && !audioBlob) {
      window.alert("Please record a voice note for the organizers.");
      return;
    }

    setIsSubmitting(true);
    try {
      let uploadedAudioUrl = null;
      let textContent = feedbackNote.trim();

      if (feedbackInputType === "audio" && audioBlob) {
        setSubmitStatusText("Converting speech to text & sending...");
        const url = await uploadVoiceBlob(audioBlob);
        uploadedAudioUrl = url;

        let transcript = "";
        try {
          transcript = await transcribeVoiceBlob(
            audioBlob,
            "feedback",
            guestLanguage
          );
        } catch (sttErr) {
          console.warn("Speech-to-text skipped:", sttErr);
        }

        if (transcript && textContent) {
          textContent = `${textContent} — ${transcript}`;
        } else if (transcript) {
          textContent = transcript;
        } else if (!textContent) {
          textContent = `Voice report (${recordingSeconds}s)`;
        }
      } else {
        setSubmitStatusText("Sending...");
      }

      const storedNote = `[${guestLanguage}] ${textContent}`;

      const { error } = await supabase.from("event_feedback").insert([
        {
          source: "web",
          language_code: guestLanguage,
          category: feedbackCategory,
          table_zone: tableZone.trim() || "General",
          note: storedNote,
          audio_url: uploadedAudioUrl,
          is_urgent: isUrgent,
          urgency: isUrgent ? "HIGH" : "NORMAL",
          resolved: false,
        },
      ]);

      if (error) throw error;

      setFeedbackNote("");
      setIsUrgent(false);
      clearAudio();
      setSuccessMessage(
        "Sent privately to the MC & organizers. It will NOT appear on the public screen."
      );
      await fetchAll();
    } catch (error) {
      console.error("Submit feedback failed:", error);
      window.alert(
        error?.message || "Could not send feedback. Please try again."
      );
    } finally {
      setIsSubmitting(false);
      setSubmitStatusText("");
    }
  }

  async function handleGenerateStory() {
    if (approvedWishes.length === 0) return;
    setIsGeneratingStory(true);
    try {
      const plainWishes = approvedWishes.map((w) => ({
        ...w,
        message: parseLanguagePrefix(w.message).body,
      }));
      const story = await generateCelebrationSummary(plainWishes);
      setAiStory(story);
    } catch (err) {
      window.alert(err.message || "Could not generate celebration story.");
    } finally {
      setIsGeneratingStory(false);
    }
  }

  async function handleApprove(wishId) {
    await supabase.from("wishes").update({ approved: true }).eq("id", wishId);
    await fetchAll();
  }

  async function handleDeleteWish(wish) {
    const confirmed = window.confirm(
      `Delete the wish from "${wish.guest_name}"?`
    );
    if (!confirmed) return;

    const storagePath = extractStoragePath(wish.audio_url);
    if (storagePath) {
      await supabase.storage.from("voice-wishes").remove([storagePath]);
    }

    await supabase.from("wishes").delete().eq("id", wish.id);
    await fetchAll();
  }

  async function handleResolveFeedback(id) {
    await supabase
      .from("event_feedback")
      .update({ resolved: true })
      .eq("id", id);
    await fetchAll();
  }

  async function handleDeleteFeedback(item) {
    const confirmed = window.confirm("Delete this organizer note?");
    if (!confirmed) return;

    const storagePath = extractStoragePath(item.audio_url);
    if (storagePath) {
      await supabase.storage.from("voice-wishes").remove([storagePath]);
    }

    await supabase.from("event_feedback").delete().eq("id", item.id);
    await fetchAll();
  }

  function showPreviousWish() {
    if (approvedWishes.length === 0) return;
    clearTimeout(audioEndTimeoutRef.current);
    setIsAudioPlaying(false);
    setCurrentWishIndex(
      (prev) => (prev - 1 + approvedWishes.length) % approvedWishes.length
    );
  }

  function showNextWish() {
    if (approvedWishes.length === 0) return;
    clearTimeout(audioEndTimeoutRef.current);
    setIsAudioPlaying(false);
    setCurrentWishIndex((prev) => (prev + 1) % approvedWishes.length);
  }

  function handleToggleSlideshowPause() {
    const nextPaused = !isPaused;
    setIsPaused(nextPaused);
    setAutoplayBlocked(false);

    if (slideshowAudioRef.current) {
      if (nextPaused) {
        slideshowAudioRef.current.pause();
      } else if (isCurrentSlideAudio) {
        slideshowAudioRef.current.play().catch(() => {
          setAutoplayBlocked(true);
        });
      }
    }
  }

  useEffect(() => {
    clearTimeout(audioEndTimeoutRef.current);
    setIsAudioPlaying(false);

    if (!isMC || !mcUnlocked || isPaused || !isCurrentSlideAudio) {
      return;
    }

    const audioEl = slideshowAudioRef.current;
    if (!audioEl) return;

    audioEl.currentTime = 0;
    const playPromise = audioEl.play();
    if (playPromise !== undefined) {
      playPromise
        .then(() => {
          setAutoplayBlocked(false);
        })
        .catch(() => {
          setAutoplayBlocked(true);
        });
    }
  }, [currentWish?.id, isMC, mcUnlocked, isPaused, isCurrentSlideAudio]);

  useEffect(() => {
    if (isPaused || approvedWishes.length <= 1) return;
    if (isCurrentSlideAudio) return;

    const timer = setInterval(() => {
      setCurrentWishIndex((prev) => (prev + 1) % approvedWishes.length);
    }, 6000);

    return () => clearInterval(timer);
  }, [isPaused, approvedWishes.length, isCurrentSlideAudio, currentWish?.id]);

  useEffect(() => {
    return () => clearTimeout(audioEndTimeoutRef.current);
  }, []);

  const parsedCurrentWish = currentWish
    ? parseLanguagePrefix(currentWish.message)
    : null;

  return (
    <div className="app">
      <header className="navbar">
        <a href="/" className="logo">
          Bagga<span>.</span>
        </a>

        <nav aria-label="Main navigation">
          {!isMC && !isKeepsake && (
            <>
              <a href="#home">Home</a>
              <a href="#how-it-works">How it works</a>
              <a href="#send-wish">Share a Wish</a>
              {activeGalleryUrl && (
                <a
                  href={activeGalleryUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Event Photos
                </a>
              )}
            </>
          )}
          <a href="/keepsake">Keepsake Vault</a>
          <a href="/mc">MC Console</a>
        </nav>
      </header>

      {/* ==================== 1. BAGGA MC & ORGANIZER CONSOLE (/mc) ==================== */}
      {isMC && !mcUnlocked && (
        <main
          className="wish-section"
          style={{ minHeight: "75vh", paddingTop: "4rem" }}
        >
          <p className="eyebrow">RESTRICTED ACCESS</p>
          <h2>Bagga MC & Organizer Console</h2>
          <p>
            Enter the event staff PIN to manage live wishes, Venue Health, and
            private organizer alerts.
          </p>

          <form
            className="wish-form"
            style={{ maxWidth: "420px", margin: "1.5rem auto" }}
            onSubmit={(e) => handleUnlock(e, "mc")}
          >
            <label htmlFor="mc-pin-input">MC Security PIN</label>
            <input
              id="mc-pin-input"
              type="password"
              inputMode="numeric"
              placeholder="Enter 4-digit PIN"
              value={pinInput}
              onChange={(e) => {
                setPinInput(e.target.value);
                setPinError("");
              }}
              required
            />
            {pinError && (
              <p style={{ color: "#b91c1c", marginBottom: "0.75rem" }}>
                {pinError}
              </p>
            )}
            <button type="submit" className="submit-button">
              Unlock MC Console
            </button>
          </form>
        </main>
      )}

      {isMC && mcUnlocked && (
        <main className="mc-page">
          <section
            className={`slideshow-section theme-${selectedTheme}`}
            id="live-display"
          >
            <div className="slideshow-header">
              <div className="slideshow-logo">
                <h1
                  style={{
                    color: "#fdf8f2",
                    textShadow: "0 2px 10px rgba(0, 0, 0, 0.55)",
                  }}
                >
                  Bagga
                </h1>
              </div>
              <h2
                style={{
                  color: "#fdf8f2",
                  textShadow: "0 2px 10px rgba(0, 0, 0, 0.55)",
                }}
              >
                Live Event Messages
              </h2>
              <p className="live-indicator">
                <span className="live-dot"></span>
                {isAudioPlaying ? "PLAYING VOICE MEMORY" : "LIVE"}
              </p>
            </div>

            <div
              className="theme-selector"
              style={{
                color: "#fdf8f2",
                textShadow: "0 1px 6px rgba(0, 0, 0, 0.55)",
              }}
            >
              <label htmlFor="theme" style={{ color: "#fdf8f2" }}>
                Presentation Theme:
              </label>
              <select
                id="theme"
                value={selectedTheme}
                onChange={(e) => setSelectedTheme(e.target.value)}
              >
                <option value="classic">Classic Ivory</option>
                <option value="champagne">Champagne Gold</option>
                <option value="sage">Sage Elegance</option>
              </select>
            </div>

            <div className="slideshow-card">
              {showPhotoQrOnScreen && activeGalleryUrl ? (
                <div style={{ textAlign: "center" }}>
                  <p className="wish-label">OFFICIAL PHOTOGRAPHER ALBUM</p>
                  <h3>Scan for Event Photos</h3>
                  <span className="wish-divider"></span>
                  <div
                    style={{
                      display: "inline-block",
                      padding: "0.85rem",
                      background: "#ffffff",
                      borderRadius: "12px",
                      margin: "0.5rem auto",
                    }}
                  >
                    <QRCodeSVG
                      value={activeGalleryUrl}
                      size={185}
                      level="H"
                      fgColor="#3f1722"
                      bgColor="#ffffff"
                    />
                  </div>
                  <p className="slideshow-message">
                    Open your camera to view and download your event photos.
                  </p>
                </div>
              ) : currentWish && parsedCurrentWish ? (
                <>
                  <p className="wish-label">
                    {currentWish.wish_type === "audio"
                      ? "A VOICE MEMORY OF LOVE"
                      : "A MESSAGE OF LOVE"}
                  </p>

                  <h3>{currentWish.guest_name}</h3>
                  <span className="wish-divider"></span>

                  {isCurrentSlideAudio ? (
                    <div style={{ margin: "1rem auto", maxWidth: "460px" }}>
                      <audio
                        key={currentWish.id}
                        ref={slideshowAudioRef}
                        controls
                        autoPlay={!isPaused}
                        src={currentWish.audio_url}
                        style={{ width: "100%" }}
                        onPlay={() => {
                          setIsAudioPlaying(true);
                          setAutoplayBlocked(false);
                        }}
                        onPause={() => setIsAudioPlaying(false)}
                        onEnded={() => {
                          setIsAudioPlaying(false);
                          if (!isPaused && approvedWishes.length > 1) {
                            audioEndTimeoutRef.current = setTimeout(() => {
                              setCurrentWishIndex(
                                (prev) => (prev + 1) % approvedWishes.length
                              );
                            }, 1500);
                          }
                        }}
                      />

                      {autoplayBlocked && !isPaused && (
                        <button
                          type="button"
                          className="submit-button"
                          style={{ marginTop: "0.75rem" }}
                          onClick={() => {
                            slideshowAudioRef.current?.play().then(() => {
                              setAutoplayBlocked(false);
                            });
                          }}
                        >
                          Enable Auto-Audio for Live Screen
                        </button>
                      )}

                      {parsedCurrentWish.body && (
                        <p className="slideshow-message">
                          "{parsedCurrentWish.body}"
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="slideshow-message">
                      "{parsedCurrentWish.body}"
                    </p>
                  )}
                </>
              ) : (
                <p>
                  Approved messages will appear here once they are ready to be
                  shared.
                </p>
              )}
            </div>

            <div className="message-counter">
              <span>
                Message{" "}
                {approvedWishes.length > 0
                  ? (currentWishIndex % approvedWishes.length) + 1
                  : 0}
              </span>
              <span className="counter-divider">/</span>
              <span>{approvedWishes.length}</span>
            </div>

            <div className="slideshow-controls">
              {showControls && (
                <>
                  <button
                    type="button"
                    className="slide-control"
                    onClick={showPreviousWish}
                    disabled={approvedWishes.length === 0}
                  >
                    <span>← Previous</span>
                  </button>

                  <button
                    type="button"
                    className="slide-control pause-control"
                    onClick={handleToggleSlideshowPause}
                    disabled={approvedWishes.length === 0}
                  >
                    <span>{isPaused ? "▶ Resume" : "Ⅱ Pause"}</span>
                  </button>

                  <button
                    type="button"
                    className="slide-control"
                    onClick={showNextWish}
                    disabled={approvedWishes.length === 0}
                  >
                    <span>Next →</span>
                  </button>

                  {activeGalleryUrl && (
                    <button
                      type="button"
                      className="slide-control"
                      onClick={() => setShowPhotoQrOnScreen((prev) => !prev)}
                    >
                      {showPhotoQrOnScreen ? "Back to Wishes" : "Show Photo QR"}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      const display = document.getElementById("live-display");
                      if (display?.requestFullscreen)
                        display.requestFullscreen();
                    }}
                  >
                    <span>⛶</span> Full Screen
                  </button>
                </>
              )}

              <button
                type="button"
                className="slide-control"
                onClick={() => setShowControls(!showControls)}
              >
                {showControls ? "Hide Controls" : "Show Controls"}
              </button>
            </div>

            <div className="slideshow-footer">
              <p>BAGGA . CELEBRATING MOMENTS</p>
            </div>
          </section>

          <section className="saved-wishes">
            <div className="dashboard-heading">
              <p className="eyebrow">{ui.eyebrow}</p>
              <h2>{ui.title}</h2>
              <p>{ui.subtitle}</p>

              <div
                style={{
                  display: "flex",
                  gap: "0.75rem",
                  justifyContent: "center",
                  alignItems: "center",
                  flexWrap: "wrap",
                  marginTop: "0.9rem",
                }}
              >
                <label htmlFor="manager-lang-select">{ui.langLabel}</label>
                <select
                  id="manager-lang-select"
                  value={managerLang}
                  onChange={(e) => handleManagerLanguageChange(e.target.value)}
                  style={{ padding: "0.45rem 0.75rem", borderRadius: "8px" }}
                >
                  <option value="en">English</option>
                  <option value="lg">Luganda</option>
                  <option value="sw">Kiswahili</option>
                </select>

                <button
                  type="button"
                  className="submit-button"
                  onClick={handleOpenPdfReport}
                >
                  {ui.pdfBtn}
                </button>
                <button type="button" onClick={() => fetchAll()}>
                  Refresh Live Data
                </button>
                <button type="button" onClick={() => handleLock("mc")}>
                  {ui.lockBtn}
                </button>
              </div>
            </div>

            <div className="wish-summary">
              <div className="summary-card">
                <h3>{pendingWishes.length}</h3>
                <p>{ui.pendingMetric}</p>
              </div>
              <div className="summary-card">
                <h3>{approvedWishes.length}</h3>
                <p>{ui.liveMetric}</p>
              </div>
              <div className="summary-card">
                <h3>{venueHealthIndex}%</h3>
                <p>
                  {ui.healthMetric} ({highUrgencyUnresolved.length} High Urgency)
                </p>
              </div>
              <div className="summary-card">
                <h3>{audienceList.length}</h3>
                <p>{ui.audienceMetric}</p>
              </div>
            </div>

            {smsStatusMessage && (
              <div
                className="success-message"
                role="status"
                style={{ marginBottom: "1.25rem" }}
              >
                <p>{smsStatusMessage}</p>
              </div>
            )}

            <div
              className="preview-actions"
              style={{
                justifyContent: "center",
                marginBottom: "1.5rem",
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                className={mcTab === "wishes" ? "submit-button" : ""}
                onClick={() => setMcTab("wishes")}
              >
                {ui.tabWishes} ({pendingWishes.length} Pending)
              </button>
              <button
                type="button"
                className={mcTab === "pulse" ? "submit-button" : ""}
                onClick={() => setMcTab("pulse")}
              >
                {ui.tabPulse} ({unresolvedFeedback.length} Open)
              </button>
              <button
                type="button"
                className={mcTab === "audience" ? "submit-button" : ""}
                onClick={() => setMcTab("audience")}
              >
                {ui.tabAudience} ({audienceList.length})
              </button>
              <button
                type="button"
                className={mcTab === "photos" ? "submit-button" : ""}
                onClick={() => setMcTab("photos")}
              >
                {ui.tabPhotos} {activeGalleryUrl ? "(Live)" : ""}
              </button>
              <button
                type="button"
                className={mcTab === "qr" ? "submit-button" : ""}
                onClick={() => setMcTab("qr")}
              >
                {ui.tabQr}
              </button>
            </div>

            {mcTab === "wishes" && (
              <>
                <div className="pending-section">
                  <h3>Messages Awaiting Approval ({pendingWishes.length})</h3>
                  {pendingWishes.length === 0 ? (
                    <p>No messages are waiting for approval.</p>
                  ) : (
                    pendingWishes.map((wish) => {
                      const parsed = parseLanguagePrefix(wish.message);
                      return (
                        <div className="wish-card" key={wish.id}>
                          <h4>
                            {wish.guest_name}{" "}
                            <small>
                              (
                              {wish.wish_type === "audio"
                                ? "Voice Note"
                                : "Written"}{" "}
                              • {LANG_BADGE[parsed.lang] || "English"})
                            </small>
                          </h4>

                          {wish.wish_type === "audio" && wish.audio_url && (
                            <audio
                              controls
                              src={wish.audio_url}
                              style={{ width: "100%", margin: "0.5rem 0" }}
                            />
                          )}

                          <p>{parsed.body}</p>

                          <div className="moderation-buttons">
                            <button
                              type="button"
                              onClick={() => handleApprove(wish.id)}
                            >
                              Approve & Display
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteWish(wish)}
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="approved-section">
                  <h3>Approved Messages ({approvedWishes.length})</h3>
                  {approvedWishes.map((wish) => {
                    const parsed = parseLanguagePrefix(wish.message);
                    return (
                      <div className="wish-card" key={wish.id}>
                        <h4>
                          {wish.guest_name}{" "}
                          <small>({LANG_BADGE[parsed.lang] || "English"})</small>
                        </h4>
                        {wish.wish_type === "audio" && wish.audio_url && (
                          <audio
                            controls
                            src={wish.audio_url}
                            style={{ width: "100%", margin: "0.5rem 0" }}
                          />
                        )}
                        <p>{parsed.body}</p>
                        <div className="moderation-buttons">
                          <button
                            type="button"
                            onClick={() => handleDeleteWish(wish)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {mcTab === "pulse" && (
              <div className="pending-section">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "0.75rem",
                    marginBottom: "1rem",
                  }}
                >
                  <h3 style={{ margin: 0 }}>
                    Private Event Feedback & USSD Triage ({feedbackList.length})
                  </h3>
                  {feedbackList.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setShowAllFeedback((prev) => !prev)}
                    >
                      {showAllFeedback ? "Show Less" : "Show All"}
                    </button>
                  )}
                </div>

                {displayedFeedback.length === 0 ? (
                  <p>No organizer or USSD notes yet.</p>
                ) : (
                  displayedFeedback.map((item) => {
                    const parsed = parseLanguagePrefix(item.note);
                    const high = isHighUrgency(item);
                    const langCode = (
                      item.language_code ||
                      parsed.lang ||
                      "en"
                    ).toLowerCase();
                    const sourceTag = String(
                      item.source || "web"
                    ).toUpperCase();

                    return (
                      <div
                        className="wish-card"
                        key={item.id}
                        style={{
                          borderLeft: high
                            ? "5px solid #b91c1c"
                            : "5px solid #6b2135",
                          opacity: item.resolved ? 0.72 : 1,
                        }}
                      >
                        <h4>
                          {high ? "HIGH URGENCY • " : "NORMAL • "}
                          {item.category} — Table/Zone:{" "}
                          {item.table_zone || "General"}{" "}
                          <small>
                            ([{sourceTag}] • {langCode.toUpperCase()}
                            {item.phone_number ? ` • ${item.phone_number}` : ""}
                            )
                          </small>
                        </h4>
                        {item.audio_url && (
                          <audio
                            controls
                            src={item.audio_url}
                            style={{ width: "100%", margin: "0.5rem 0" }}
                          />
                        )}
                        <p>{parsed.body}</p>
                        <div className="moderation-buttons">
                          {!item.resolved ? (
                            <button
                              type="button"
                              onClick={() => handleResolveFeedback(item.id)}
                            >
                              Mark Handled
                            </button>
                          ) : (
                            <small>✓ Handled by organizers</small>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteFeedback(item)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {mcTab === "audience" && (
              <div className="pending-section">
                <h3>Broadcast SMS to Captured Audience ({audienceList.length})</h3>
                <form
                  className="wish-form"
                  style={{ maxWidth: "560px", margin: "0 auto 1.75rem" }}
                  onSubmit={handleSendBroadcast}
                >
                  <label htmlFor="broadcast-sms-input">
                    Announcement or Thank-You SMS Message
                  </label>
                  <input
                    id="broadcast-sms-input"
                    type="text"
                    placeholder="e.g., Thank you for celebrating with us on Bagga!"
                    value={broadcastMessage}
                    onChange={(e) => setBroadcastMessage(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="submit-button"
                    disabled={isSendingBroadcast}
                  >
                    {isSendingBroadcast
                      ? "Sending Broadcast..."
                      : "Send Broadcast SMS"}
                  </button>
                </form>

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "0.75rem",
                    marginBottom: "1rem",
                  }}
                >
                  <h3 style={{ margin: 0 }}>
                    Captured Audience Directory ({audienceList.length})
                  </h3>
                  {audienceList.length > 6 && (
                    <button
                      type="button"
                      onClick={() => setShowAllAudience((prev) => !prev)}
                    >
                      {showAllAudience ? "Show Less" : "Show All"}
                    </button>
                  )}
                </div>

                {displayedAudience.length === 0 ? (
                  <p>
                    Captured USSD and SMS attendee phone numbers will appear here
                    automatically once USSD sessions run.
                  </p>
                ) : (
                  displayedAudience.map((member) => {
                    const phone = member.phone_number;
                    return (
                      <div className="wish-card" key={member.id || phone}>
                        <h4>
                          {phone}{" "}
                          <small>
                            (Lang:{" "}
                            {String(member.preferred_lang || "en").toUpperCase()}{" "}
                            • Notes: {member.notes_count ?? 0})
                          </small>
                        </h4>
                        {member.last_seen_at && (
                          <small>
                            Last active:{" "}
                            {new Date(member.last_seen_at).toLocaleString()}
                          </small>
                        )}
                        <div
                          className="moderation-buttons"
                          style={{ marginTop: "0.75rem" }}
                        >
                          <input
                            type="text"
                            placeholder={`Reply SMS to ${phone}...`}
                            value={replyDrafts[phone] || ""}
                            onChange={(e) =>
                              setReplyDrafts((prev) => ({
                                ...prev,
                                [phone]: e.target.value,
                              }))
                            }
                            style={{
                              flex: 1,
                              minWidth: "200px",
                              padding: "0.55rem 0.75rem",
                              borderRadius: "8px",
                              border: "1px solid #d6c7b8",
                            }}
                          />
                          <button
                            type="button"
                            disabled={sendingReplyPhone === phone}
                            onClick={() => handleSendDirectReply(phone)}
                          >
                            {sendingReplyPhone === phone
                              ? "Sending..."
                              : "Send Reply"}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {mcTab === "photos" && (
              <div className="pending-section">
                <h3>Photographer & Event Photo Link</h3>
                <p>
                  Paste the photographer's Google Drive, Google Photos, Pixieset,
                  or Dropbox album link so every attendee and the couple can
                  browse and download their photos.
                </p>

                <form
                  className="wish-form"
                  style={{ maxWidth: "540px", margin: "1.25rem auto" }}
                  onSubmit={handleSaveGalleryLink}
                >
                  <label htmlFor="photographer-gallery-url">
                    Photographer Photo Album URL
                  </label>
                  <input
                    id="photographer-gallery-url"
                    type="url"
                    placeholder="https://photos.app.goo.gl/... or Google Drive link"
                    value={galleryInput}
                    onChange={(e) => {
                      setGalleryInput(e.target.value);
                      setGalleryStatusMessage("");
                    }}
                  />

                  <div
                    className="preview-actions"
                    style={{ marginTop: "0.75rem", flexWrap: "wrap" }}
                  >
                    <button
                      type="submit"
                      className="submit-button"
                      disabled={isSavingGallery}
                    >
                      {isSavingGallery ? "Saving Link..." : "Save Photo Link"}
                    </button>

                    {activeGalleryUrl && (
                      <>
                        <button type="button" onClick={handleCopyGalleryLink}>
                          {galleryCopied
                            ? "✓ Photo Link Copied!"
                            : "Copy Photo Link"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setShowPhotoQrOnScreen((prev) => !prev)
                          }
                        >
                          {showPhotoQrOnScreen
                            ? "Hide QR on Live Screen"
                            : "Show QR on Live Screen"}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            setGalleryInput("");
                            setGalleryUrl("");
                            setShowPhotoQrOnScreen(false);
                            await supabase.from("event_settings").upsert(
                              {
                                id: 1,
                                gallery_url: "",
                                updated_at: new Date().toISOString(),
                              },
                              { onConflict: "id" }
                            );
                            setGalleryStatusMessage(
                              "Photo gallery link cleared."
                            );
                          }}
                        >
                          Clear Link
                        </button>
                      </>
                    )}
                  </div>

                  {galleryStatusMessage && (
                    <div
                      className="success-message"
                      role="status"
                      style={{ marginTop: "1rem" }}
                    >
                      <p>{galleryStatusMessage}</p>
                    </div>
                  )}

                  {activeGalleryUrl && (
                    <div
                      style={{
                        background: "#ffffff",
                        border: "2px solid #e7ddd3",
                        borderRadius: "16px",
                        padding: "1.5rem",
                        textAlign: "center",
                        marginTop: "1.25rem",
                      }}
                    >
                      <p
                        className="eyebrow"
                        style={{ marginBottom: "0.35rem" }}
                      >
                        GUEST PHOTO DOWNLOAD QR
                      </p>
                      <div
                        style={{
                          display: "inline-block",
                          padding: "0.85rem",
                          background: "#ffffff",
                          borderRadius: "12px",
                        }}
                      >
                        <QRCodeSVG
                          value={activeGalleryUrl}
                          size={190}
                          level="H"
                          fgColor="#3f1722"
                          bgColor="#ffffff"
                        />
                      </div>
                      <p style={{ marginTop: "0.75rem", fontSize: "0.95rem" }}>
                        Guests can tap <strong>Event Photos</strong> on the app
                        or scan this QR code to open the album.
                      </p>
                      <small
                        style={{
                          display: "block",
                          marginTop: "0.35rem",
                          wordBreak: "break-all",
                          opacity: 0.75,
                        }}
                      >
                        {activeGalleryUrl}
                      </small>
                    </div>
                  )}
                </form>
              </div>
            )}

            {mcTab === "qr" && (
              <div className="pending-section">
                <h3>Printable Event & Table QR Generator</h3>
                <p>
                  Print or display this QR code on reception tables so guests
                  scan straight into Bagga on their phones.
                </p>

                <div
                  className="wish-form"
                  style={{ maxWidth: "520px", margin: "1.25rem auto" }}
                >
                  <label htmlFor="qr-event-title">Celebration Title</label>
                  <input
                    id="qr-event-title"
                    type="text"
                    placeholder="e.g., Sarah & David's Celebration"
                    value={qrEventTitle}
                    onChange={(e) => setQrEventTitle(e.target.value)}
                  />

                  <label htmlFor="qr-table-label">
                    Table or Zone Label (optional — auto-fills for guests)
                  </label>
                  <input
                    id="qr-table-label"
                    type="text"
                    placeholder="e.g., Table 4, VIP Tent"
                    value={qrTableLabel}
                    onChange={(e) => setQrTableLabel(e.target.value)}
                  />

                  <label htmlFor="qr-default-lang">
                    Default Guest Language on Scan
                  </label>
                  <select
                    id="qr-default-lang"
                    value={qrDefaultLang}
                    onChange={(e) => setQrDefaultLang(e.target.value)}
                    style={{
                      width: "100%",
                      padding: "0.85rem",
                      borderRadius: "8px",
                      marginBottom: "1rem",
                    }}
                  >
                    {GUEST_LANGUAGES.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.label}
                      </option>
                    ))}
                  </select>

                  <div
                    style={{
                      background: "#ffffff",
                      border: "2px solid #e7ddd3",
                      borderRadius: "16px",
                      padding: "1.75rem",
                      textAlign: "center",
                      margin: "1rem 0",
                    }}
                  >
                    <p className="eyebrow" style={{ marginBottom: "0.35rem" }}>
                      BAGGA GUESTBOOK
                    </p>
                    <h3 style={{ marginBottom: "0.25rem" }}>
                      {qrEventTitle || "Our Celebration"}
                    </h3>
                    {qrTableLabel.trim() && (
                      <p
                        style={{
                          fontWeight: 600,
                          color: "#6b2135",
                          marginBottom: "0.75rem",
                        }}
                      >
                        {qrTableLabel.trim()}
                      </p>
                    )}

                    <div
                      style={{
                        display: "inline-block",
                        padding: "1rem",
                        background: "#ffffff",
                        borderRadius: "12px",
                      }}
                    >
                      <QRCodeSVG
                        value={generatedQrUrl}
                        size={210}
                        level="H"
                        fgColor="#3f1722"
                        bgColor="#ffffff"
                      />
                    </div>

                    <p style={{ marginTop: "0.85rem", fontSize: "0.95rem" }}>
                      Scan to leave a written wish, record a voice blessing, or
                      message the organizers.
                    </p>
                    <small
                      style={{
                        display: "block",
                        marginTop: "0.4rem",
                        wordBreak: "break-all",
                        opacity: 0.7,
                      }}
                    >
                      {generatedQrUrl}
                    </small>
                  </div>

                  <div
                    className="preview-actions"
                    style={{ justifyContent: "center" }}
                  >
                    <button
                      type="button"
                      className="submit-button"
                      onClick={() => window.print()}
                    >
                      Print Table QR Card
                    </button>
                    <button type="button" onClick={handleCopyQrLink}>
                      {qrCopied ? "✓ Link Copied!" : "Copy Guest Link"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>
        </main>
      )}

      {/* ==================== 2. KEEPSAKE VAULT (/keepsake) ==================== */}
      {isKeepsake && !coupleUnlocked && (
        <main
          className="wish-section"
          style={{ minHeight: "75vh", paddingTop: "4rem" }}
        >
          <p className="eyebrow">PRIVATE KEEPSAKE</p>
          <h2>Host & Couple Memory Vault</h2>
          <p>
            Enter the vault PIN to read and listen to all saved celebration
            memories.
          </p>

          <form
            className="wish-form"
            style={{ maxWidth: "420px", margin: "1.5rem auto" }}
            onSubmit={(e) => handleUnlock(e, "couple")}
          >
            <label htmlFor="couple-pin-input">Keepsake PIN</label>
            <input
              id="couple-pin-input"
              type="password"
              inputMode="numeric"
              placeholder="Enter 4-digit PIN"
              value={pinInput}
              onChange={(e) => {
                setPinInput(e.target.value);
                setPinError("");
              }}
              required
            />
            {pinError && (
              <p style={{ color: "#b91c1c", marginBottom: "0.75rem" }}>
                {pinError}
              </p>
            )}
            <button type="submit" className="submit-button">
              Open Keepsake Vault
            </button>
          </form>
        </main>
      )}

      {isKeepsake && coupleUnlocked && (
        <main className="saved-wishes" style={{ paddingTop: "3rem" }}>
          <div className="dashboard-heading">
            <p className="eyebrow">FOREVER ARCHIVE</p>
            <h2>Bagga Keepsake Book</h2>
            <p>
              Every approved written note, voice recording, and official
              photographer album from your celebration.
            </p>
            <div
              className="preview-actions"
              style={{
                justifyContent: "center",
                marginTop: "1rem",
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                className="submit-button"
                onClick={handleGenerateStory}
                disabled={isGeneratingStory || approvedWishes.length === 0}
              >
                {isGeneratingStory
                  ? "Crafting AI Foreword..."
                  : "Generate AI Celebration Story"}
              </button>
              {activeGalleryUrl && (
                <a
                  href={activeGalleryUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="secondary-button"
                >
                  Open Photographer Photo Gallery
                </a>
              )}
              <button type="button" onClick={() => window.print()}>
                Save / Print Memory Book
              </button>
              <button type="button" onClick={() => handleLock("couple")}>
                Lock Vault
              </button>
            </div>
          </div>

          {aiStory && (
            <div
              className="wish-card"
              style={{
                borderLeft: "5px solid #b68d40",
                background: "#fdfbf7",
                marginBottom: "2rem",
              }}
            >
              <p className="eyebrow">AI KEEPSAKE FOREWORD</p>
              <h3>The Story of Your Celebration</h3>
              <p style={{ whiteSpace: "pre-line", lineHeight: 1.7 }}>
                {aiStory}
              </p>
            </div>
          )}

          {approvedWishes.length === 0 ? (
            <p style={{ textAlign: "center" }}>
              Approved wishes will be preserved here for the hosts and couple.
            </p>
          ) : (
            approvedWishes.map((wish) => {
              const parsed = parseLanguagePrefix(wish.message);
              return (
                <div className="wish-card" key={wish.id}>
                  <h4>
                    {wish.guest_name}{" "}
                    <small>({LANG_BADGE[parsed.lang] || "English"})</small>
                  </h4>
                  <small>{new Date(wish.created_at).toLocaleString()}</small>
                  {wish.wish_type === "audio" && wish.audio_url && (
                    <audio
                      controls
                      src={wish.audio_url}
                      style={{ width: "100%", margin: "0.75rem 0" }}
                    />
                  )}
                  <p>{parsed.body}</p>
                </div>
              );
            })
          )}
        </main>
      )}

      {/* ==================== 3. GUEST EXPERIENCE (/) ==================== */}
      {!isMC && !isKeepsake && (
        <main>
          <section className="hero" id="home">
            <p className="eyebrow">A MOMENT WORTH REMEMBERING</p>
            <h1 className="hero-title">
              <span>Your words deserve</span>
              <span className="hero-highlight">to be remembered.</span>
            </h1>
            <p className="hero-description">
              Leave a written wish, record a voice blessing in your preferred
              language, or send a quiet note to the event organizers in real
              time.
            </p>
            <div className="hero-buttons">
              <a href="#send-wish" className="primary-button">
                Leave a Message
              </a>
              {activeGalleryUrl ? (
                <a
                  href={activeGalleryUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="secondary-button"
                >
                  View & Download Event Photos
                </a>
              ) : (
                <a href="#how-it-works" className="secondary-button">
                  Discover Bagga
                </a>
              )}
            </div>
            <div className="hero-note">
              <span></span>Bagga — for celebration wishes, voice memories, live
              venue care, and keepsakes.
            </div>
          </section>

          <section className="how-section" id="how-it-works">
            <p className="eyebrow">A MEMORY IN THREE SIMPLE STEPS</p>
            <h2>Make your words part of the celebration</h2>
            <p>
              Type or speak from the heart, preview before sending, and share in
              the celebration.
            </p>

            <div className="steps-grid">
              <div className="step-card">
                <span className="step-number">01</span>
                <h3>Write or Record</h3>
                <p>
                  Type a heartfelt wish, record a 60-second voice note, or send
                  private feedback to the MC.
                </p>
              </div>

              <div className="step-card">
                <span className="step-number">02</span>
                <h3>Preview & Submit</h3>
                <p>
                  Read or listen back to your memory before sending it live.
                </p>
              </div>

              <div className="step-card">
                <span className="step-number">03</span>
                <h3>Make It Memorable</h3>
                <p>
                  Approved wishes appear on the live screen and stay saved in
                  the keepsake book.
                </p>
              </div>
            </div>
          </section>

          <section className="wish-section" id="send-wish">
            <p className="eyebrow">A NOTE FROM THE HEART</p>
            <h2>Leave a beautiful memory</h2>
            <p>
              Choose whether to send a public celebration wish or a private note
              to the event team.
            </p>

            {activeGalleryUrl && (
              <div
                style={{
                  maxWidth: "520px",
                  margin: "0 auto 1.5rem",
                  padding: "1rem 1.25rem",
                  borderRadius: "12px",
                  border: "1px solid #e7ddd3",
                  background: "#fdfbf7",
                  textAlign: "center",
                }}
              >
                <p style={{ marginBottom: "0.65rem", fontWeight: 500 }}>
                  Looking for photos from today's celebration?
                </p>
                <a
                  href={activeGalleryUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="secondary-button"
                >
                  Open Photographer Photo Gallery
                </a>
              </div>
            )}

            <div
              className="preview-actions"
              style={{ justifyContent: "center", marginBottom: "1.5rem" }}
            >
              <button
                type="button"
                className={submissionMode === "wish" ? "submit-button" : ""}
                onClick={() => {
                  stopRecording();
                  clearAudio();
                  setSubmissionMode("wish");
                  setShowPreview(false);
                  setSuccessMessage("");
                }}
              >
                Wish for the Couple
              </button>
              <button
                type="button"
                className={submissionMode === "feedback" ? "submit-button" : ""}
                onClick={() => {
                  stopRecording();
                  clearAudio();
                  setSubmissionMode("feedback");
                  setShowPreview(false);
                  setSuccessMessage("");
                }}
              >
                Whisper to Organizers (Private)
              </button>
            </div>

            {submissionMode === "wish" ? (
              <form className="wish-form" onSubmit={handleSubmitWish}>
                {!showPreview ? (
                  <>
                    <label htmlFor="guest-language">
                      Language for your wish & voice note
                    </label>
                    <select
                      id="guest-language"
                      value={guestLanguage}
                      onChange={(e) => setGuestLanguage(e.target.value)}
                      style={{
                        width: "100%",
                        padding: "0.85rem",
                        borderRadius: "8px",
                        marginBottom: "1rem",
                      }}
                    >
                      {GUEST_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.label}
                        </option>
                      ))}
                    </select>

                    <label htmlFor="guest-display-name">Your name</label>
                    <input
                      id="guest-display-name"
                      type="text"
                      placeholder="How should we address you?"
                      autoComplete="name"
                      value={guestName}
                      onChange={(e) => {
                        setGuestName(e.target.value);
                        setSuccessMessage("");
                      }}
                      required
                    />

                    <div
                      className="preview-actions"
                      style={{ margin: "0.75rem 0" }}
                    >
                      <button
                        type="button"
                        className={wishType === "text" ? "submit-button" : ""}
                        onClick={() => {
                          stopRecording();
                          clearAudio();
                          setWishType("text");
                        }}
                      >
                        Write a Wish
                      </button>
                      <button
                        type="button"
                        className={wishType === "audio" ? "submit-button" : ""}
                        onClick={() => setWishType("audio")}
                      >
                        Record Voice Note
                      </button>
                    </div>

                    {wishType === "text" ? (
                      <>
                        <label htmlFor="message">Your message</label>
                        <textarea
                          id="message"
                          placeholder="Write something meaningful..."
                          rows="5"
                          maxLength={500}
                          value={message}
                          onChange={(e) => {
                            setMessage(e.target.value);
                            setSuccessMessage("");
                          }}
                          required
                        />
                        <div className="character-counter">
                          {message.length} / 500 characters
                        </div>
                      </>
                    ) : (
                      <div style={{ margin: "1rem 0", textAlign: "center" }}>
                        {!isRecording && !audioPreviewUrl && (
                          <button
                            type="button"
                            className="submit-button"
                            onClick={() => startRecording("wish")}
                          >
                            Tap to Start Recording (Max 60s)
                          </button>
                        )}

                        {isRecording && recordingTarget === "wish" && (
                          <div>
                            <p>Recording... {recordingSeconds}s / 60s</p>
                            <button
                              type="button"
                              className="submit-button"
                              onClick={stopRecording}
                            >
                              Stop Recording
                            </button>
                          </div>
                        )}

                        {audioPreviewUrl &&
                          !isRecording &&
                          recordingTarget === "wish" && (
                            <div>
                              <audio
                                controls
                                src={audioPreviewUrl}
                                style={{
                                  width: "100%",
                                  marginBottom: "0.75rem",
                                }}
                              />
                              <button type="button" onClick={clearAudio}>
                                Re-record Voice Note
                              </button>
                            </div>
                          )}

                        <label
                          htmlFor="audio-caption"
                          style={{
                            display: "block",
                            marginTop: "1rem",
                            textAlign: "left",
                          }}
                        >
                          Optional short note (speech-to-text fills text
                          automatically)
                        </label>
                        <input
                          id="audio-caption"
                          type="text"
                          placeholder="e.g., Blessing from Uncle David & family"
                          value={message}
                          onChange={(e) => setMessage(e.target.value)}
                        />
                      </div>
                    )}

                    <button
                      type="button"
                      className="submit-button"
                      onClick={handlePreview}
                    >
                      Preview Your Message
                    </button>
                  </>
                ) : (
                  <div className="wish-preview">
                    <p className="eyebrow">
                      YOUR MESSAGE • {LANG_BADGE[guestLanguage] || "English"}
                    </p>
                    <h3>A little something for you</h3>
                    <p>
                      <strong>From:</strong> {guestName}
                    </p>
                    {wishType === "audio" && audioPreviewUrl && (
                      <audio
                        controls
                        src={audioPreviewUrl}
                        style={{ width: "100%", margin: "0.75rem 0" }}
                      />
                    )}
                    {message && <p className="preview-message">{message}</p>}

                    <div className="preview-actions">
                      <button
                        type="button"
                        onClick={() => setShowPreview(false)}
                        disabled={isSubmitting}
                      >
                        Edit Message
                      </button>
                      <button
                        type="submit"
                        className="submit-button"
                        disabled={isSubmitting}
                      >
                        {isSubmitting
                          ? submitStatusText || "Sending..."
                          : "Submit Message"}
                      </button>
                    </div>
                  </div>
                )}

                {successMessage && (
                  <div className="success-message" role="status">
                    <h3>Thank you for sharing!</h3>
                    <p>{successMessage}</p>
                  </div>
                )}
              </form>
            ) : (
              <form className="wish-form" onSubmit={handleSubmitFeedback}>
                <label htmlFor="fb-language">
                  Language for your note or voice report
                </label>
                <select
                  id="fb-language"
                  value={guestLanguage}
                  onChange={(e) => setGuestLanguage(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "0.85rem",
                    borderRadius: "8px",
                    marginBottom: "1rem",
                  }}
                >
                  {GUEST_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>

                <label htmlFor="fb-category">What is this about?</label>
                <select
                  id="fb-category"
                  value={feedbackCategory}
                  onChange={(e) => setFeedbackCategory(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "0.85rem",
                    borderRadius: "8px",
                    marginBottom: "1rem",
                  }}
                >
                  <option value="Comfort & Seating">Comfort & Seating</option>
                  <option value="Food & Refreshments">
                    Food & Refreshments
                  </option>
                  <option value="Sound & Music">Sound & Music</option>
                  <option value="Compliment / Praise">
                    Compliment / Praise
                  </option>
                </select>

                <label htmlFor="table-zone">
                  Table number or area (optional)
                </label>
                <input
                  id="table-zone"
                  type="text"
                  placeholder="e.g., Table 4, Near the entrance"
                  value={tableZone}
                  onChange={(e) => setTableZone(e.target.value)}
                />

                <div
                  className="preview-actions"
                  style={{ margin: "0.75rem 0" }}
                >
                  <button
                    type="button"
                    className={
                      feedbackInputType === "text" ? "submit-button" : ""
                    }
                    onClick={() => {
                      stopRecording();
                      clearAudio();
                      setFeedbackInputType("text");
                    }}
                  >
                    Type Note
                  </button>
                  <button
                    type="button"
                    className={
                      feedbackInputType === "audio" ? "submit-button" : ""
                    }
                    onClick={() => setFeedbackInputType("audio")}
                  >
                    Record Voice Report
                  </button>
                </div>

                {feedbackInputType === "text" ? (
                  <>
                    <label htmlFor="fb-note">
                      Your private note to the MC / organizers
                    </label>
                    <textarea
                      id="fb-note"
                      rows="4"
                      placeholder="Let us know how we can make your experience better right now, or share praise for the team..."
                      value={feedbackNote}
                      onChange={(e) => {
                        setFeedbackNote(e.target.value);
                        setSuccessMessage("");
                      }}
                      required
                    />
                  </>
                ) : (
                  <div style={{ margin: "1rem 0", textAlign: "center" }}>
                    {!isRecording && !audioPreviewUrl && (
                      <button
                        type="button"
                        className="submit-button"
                        onClick={() => startRecording("feedback")}
                      >
                        Tap to Record Private Voice Note (Max 60s)
                      </button>
                    )}

                    {isRecording && recordingTarget === "feedback" && (
                      <div>
                        <p>Recording... {recordingSeconds}s / 60s</p>
                        <button
                          type="button"
                          className="submit-button"
                          onClick={stopRecording}
                        >
                          Stop Recording
                        </button>
                      </div>
                    )}

                    {audioPreviewUrl &&
                      !isRecording &&
                      recordingTarget === "feedback" && (
                        <div>
                          <audio
                            controls
                            src={audioPreviewUrl}
                            style={{
                              width: "100%",
                              marginBottom: "0.75rem",
                            }}
                          />
                          <button type="button" onClick={clearAudio}>
                            Re-record Voice Note
                          </button>
                        </div>
                      )}

                    <label
                      htmlFor="fb-audio-note"
                      style={{
                        display: "block",
                        marginTop: "1rem",
                        textAlign: "left",
                      }}
                    >
                      Optional short note (speech-to-text fills text
                      automatically)
                    </label>
                    <input
                      id="fb-audio-note"
                      type="text"
                      placeholder="e.g., Audio clip about Table 6 seating"
                      value={feedbackNote}
                      onChange={(e) => setFeedbackNote(e.target.value)}
                    />
                  </div>
                )}

                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    margin: "0.75rem 0 1.25rem",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isUrgent}
                    onChange={(e) => setIsUrgent(e.target.checked)}
                    style={{ width: "auto" }}
                  />
                  Needs immediate attention during the event
                </label>

                <button
                  type="submit"
                  className="submit-button"
                  disabled={isSubmitting}
                >
                  {isSubmitting
                    ? submitStatusText || "Sending..."
                    : "Send Privately to Organizers"}
                </button>

                {successMessage && (
                  <div className="success-message" role="status">
                    <h3>Note Received</h3>
                    <p>{successMessage}</p>
                  </div>
                )}
              </form>
            )}
          </section>
        </main>
      )}

      <footer>
        <p>Bagga © 2026. Made for meaningful moments.</p>
      </footer>
    </div>
  );
}

export default App;