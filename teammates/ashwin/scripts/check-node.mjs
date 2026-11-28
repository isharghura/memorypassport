// Fail fast with a clear message instead of a cryptic error on old Node versions.
const [maj, min] = process.versions.node.split(".").map(Number);
if (maj < 22 || (maj === 22 && min < 13)) {
  console.error(`\n  Memory Passport needs Node.js 22.13 or newer (you have ${process.versions.node}).`);
  console.error(`  Windows: winget install OpenJS.NodeJS.LTS   (then reopen the terminal)`);
  console.error(`  Other:   https://nodejs.org  (LTS)\n`);
  process.exit(1);
}
