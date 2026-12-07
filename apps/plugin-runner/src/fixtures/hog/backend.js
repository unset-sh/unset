// Spins forever, or allocates until the container's memory limit stops it.
export default ({ mode }) => {
  const kept = [];
  for (;;) if (mode === "memory") kept.push(new Uint8Array(1 << 20).fill(1));
};
