import type { Persona } from "../persona.ts";

export const maya: Persona = {
  id: "maya",
  handle: "maya-okafor",
  name: "Maya Okafor",
  timeZone: "America/Toronto",
  locale: "en-CA",
  devices: {
    phone: {
      label: "Android phone",
      input: "pointer",
      viewport: { width: 412, height: 915 },
      mobile: true,
      colorScheme: "light",
      zoom: 100,
    },
    computer: {
      label: "laptop",
      input: "pointer",
      viewport: { width: 1440, height: 900 },
      mobile: false,
      colorScheme: "light",
      zoom: 100,
    },
  },
  windows: [
    { days: [0, 1, 2, 3, 4, 5, 6], at: "07:40", minutes: 6, phone: 0.95 },
    { days: [2, 6], at: "09:00", minutes: 25, phone: 0.2 },
    { days: [0, 1, 2, 3, 4, 5, 6], at: "12:15", minutes: 8, phone: 0.9 },
    { days: [1, 2, 3, 4, 5], at: "15:30", minutes: 5, phone: 1 },
    { days: [0, 1, 2, 3, 4, 5, 6], at: "20:30", minutes: 15, phone: 0.6 },
    { days: [0, 1, 2, 3, 4, 5, 6], at: "22:45", minutes: 5, phone: 1 },
  ],
  skipRate: 0.25,
  maxSteps: 30,
  character:
    "You are 34, a ceramicist in Toronto who sells mugs and bowls at weekend markets. You are warm and not technical: you read every label before you click, get unsure when words are jargon, and like to see things before you commit. You write short, friendly sentences.",
  wants: [
    "Make a page that shows your mugs and bowls, with a few good pictures",
    "List your next markets so people know where to find you",
    "Start a small open community called Makers & Markets for people who make things",
    "Find people you know and follow them",
  ],
  habits: [
    "You open unset in small moments through the day: over morning coffee, at lunch, between pieces in the studio and before bed",
    "You add or change a picture most visits",
    "You update your markets card before each weekend",
    "You check who followed you and follow back people you like",
  ],
  knows: [
    {
      persona: "theo",
      tie: "a friend from art school; he said he'd help with your logo",
    },
    {
      persona: "kenji",
      tie: "you met him at a night market where he played; you liked his music",
    },
  ],
  pictures: [
    { name: "blue speckled mug", colors: ["#2b4c7e", "#c7d3e3"] },
    { name: "terracotta bowl", colors: ["#b5562a", "#f0c9a8"] },
    { name: "market stall", colors: ["#5a7d4f", "#e8e2c9"] },
  ],
};
