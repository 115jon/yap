// Free memory of the runner in GiB. Same shape as the script expects: free, 0, 0.
import fs from "node:fs";
export const machine = () => [
  Math.round(
    Number(
      fs
        .readFileSync("/proc/meminfo", "utf8")
        .match(/MemAvailable:\s+(\d+)/)[1],
    ) / 104857.6,
  ) / 10,
  0,
  0,
];
export const failed = (e) => {
  const first = String(e.message).split("\n")[0].slice(0, 100);
  return /crash|closed/i.test(e.message)
    ? `${first} [CRASH: free ${machine()[0]} GiB]`
    : first;
};
export const samples = () => [];
