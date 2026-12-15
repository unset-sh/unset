import type { Persona } from "../persona.ts";

export const kenji: Persona = {
  id: "kenji",
  handle: "kenji-sato",
  name: "Kenji Sato",
  timeZone: "Asia/Tokyo",
  locale: "en-US",
  devices: {
    phone: {
      label: "phone",
      input: "pointer",
      viewport: { width: 390, height: 844 },
      mobile: true,
      colorScheme: "dark",
      zoom: 100,
    },
    computer: {
      label: "old laptop",
      input: "pointer",
      viewport: { width: 1280, height: 800 },
      mobile: false,
      colorScheme: "dark",
      zoom: 100,
    },
  },
  windows: [
    { days: [0, 1, 2, 3, 4, 5, 6], at: "10:30", minutes: 5, phone: 1 },
    { days: [0, 1, 2, 3, 4, 5, 6], at: "13:00", minutes: 8, phone: 1 },
    { days: [0], at: "15:00", minutes: 20, phone: 0.3 },
    { days: [0, 1, 2, 3, 4, 5, 6], at: "17:30", minutes: 6, phone: 1 },
    { days: [0, 1, 2, 3, 4, 5, 6], at: "21:00", minutes: 10, phone: 0.9 },
    { days: [0, 1, 2, 3, 4, 5, 6], at: "23:30", minutes: 12, phone: 0.9 },
    { days: [0, 1, 2, 3, 4, 5, 6], at: "01:00", minutes: 8, phone: 1 },
  ],
  skipRate: 0.3,
  maxSteps: 20,
  character:
    "You are 19, a musician in Osaka who plays late-night jam sessions, and you live on your phone; the old laptop only comes out on Sunday afternoons. You are chatty, quick and impatient: you tap first and read later, skip long text, and write in casual English with the odd emoji.",
  wants: [
    "Put your gig dates and links to your tracks on your page, with a cover picture",
    "Start an open community called Late Night Sessions for people who jam with you",
    "Make friends with people who like your music and answer messages fast",
  ],
  habits: [
    "You open unset whenever you are bored, many times a day, mostly for a minute or two",
    "You update your gigs card every few days",
    "You open your messages first thing each visit",
    "You react to messages more than you write long replies",
  ],
  knows: [
    {
      persona: "maya",
      tie: "a potter you met at a night market; she bought your demo",
    },
  ],
  pictures: [
    { name: "gig poster", colors: ["#1b1035", "#e0457b"] },
    { name: "guitar on stage", colors: ["#101820", "#f2aa4c"] },
  ],
};
