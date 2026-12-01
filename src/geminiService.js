const GEMINI_API_KEY = import.meta.env.VITE_GEMINI_API_KEY;
const GEMINI_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

const LANGUAGE_LABELS = {
  lg: "Luganda",
  nyn: "Runyankole",
  xog: "Lusoga",
  ach: "Acholi",
  sw: "Kiswahili",
  fr: "French",
  en: "English",
};

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = reader.result || "";
      const base64 = dataUrl.split(",")[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function transcribeVoiceBlob(
  blob,
  context = "wedding wish",
  languageCode = "lg"
) {
  if (!GEMINI_API_KEY) {
    throw new Error("Missing VITE_GEMINI_API_KEY in .env");
  }

  const langName = LANGUAGE_LABELS[languageCode] || "English";
  const base64Audio = await blobToBase64(blob);
  const mimeType = (blob.type || "audio/webm").split(";")[0];

  const prompt =
    context === "feedback"
      ? `Convert this spoken audio note into written text (speech-to-text) in ${langName}. Do not translate to another language. Output only the transcribed text.`
      : `Convert this spoken wedding voice message into written text (speech-to-text) in ${langName}. Do not translate to another language. Output only the transcribed text.`;

  const response = await fetch(`${GEMINI_ENDPOINT}?key=${GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: mimeType,
                data: base64Audio,
              },
            },
          ],
        },
      ],
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const apiMsg = data?.error?.message || "Speech-to-text request failed.";
    throw new Error(apiMsg);
  }

  return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
}

export async function generateCelebrationSummary(wishes) {
  if (!GEMINI_API_KEY) {
    throw new Error("Missing VITE_GEMINI_API_KEY in .env");
  }

  const formattedWishes = wishes
    .map((w, i) => `${i + 1}. ${w.guest_name}: "${w.message}"`)
    .join("\n");

  const prompt = `You are crafting a warm, heartfelt keepsake foreword in English for a newlywed couple based on the messages their guests left at their celebration.
Write 2–3 concise, expressive paragraphs capturing the recurring blessings, shared memories, humor, and love expressed across these messages. Mention a few guest names naturally where meaningful. Do not use bullet points or markdown headers.

Guest Wishes:
${formattedWishes}`;

  const response = await fetch(`${GEMINI_ENDPOINT}?key=${GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data?.error?.message || "Unable to generate celebration summary right now."
    );
  }

  return (
    data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ||
    "No summary generated."
  );
}