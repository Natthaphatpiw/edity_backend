/** Font catalog without next/font, so server code (AI prompts) can import it. */
export const FONT_META = {
  "noto-sans-thai": { label: "Noto Sans Thai", mood: "อ่านง่าย กลาง ๆ ใช้กับซับได้ทุกแนว" },
  kanit: { label: "Kanit", mood: "หนา ชัด วัยรุ่น เฮดไลน์ TikTok" },
  prompt: { label: "Prompt", mood: "โมเดิร์น สะอาด รีวิวสินค้า" },
  mitr: { label: "Mitr", mood: "กลมมน เป็นมิตร น่ารัก" },
  itim: { label: "Itim", mood: "ลายมือน่ารัก Lemon8 พาสเทล" },
  sriracha: { label: "Sriracha", mood: "ลายมือสนุก ขี้เล่น" },
  "chakra-petch": { label: "Chakra Petch", mood: "เทค เกมมิ่ง แกดเจ็ต" },
  pridi: { label: "Pridi", mood: "หรูหรา มีเชิง น้ำหอม/แบรนด์พรีเมียม" },
} as const;

export type VideoFontKey = keyof typeof FONT_META;
