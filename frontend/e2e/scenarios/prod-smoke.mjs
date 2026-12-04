/**
 * Black-box delivery probe against a DEPLOYED instance (no __awful handle):
 * two fresh identities, a throwaway room, and wall-clock timing of how long
 * a sent message takes to appear in the other peer's DOM.
 *
 *   AWFUL_URL=https://awful.frav.in node scenarios/prod-smoke.mjs
 */
import { Peer, closeAll } from "../driver.mjs";
import { Check } from "../assert.mjs";

const check = new Check("deployed instance delivers messages promptly");
const ports = [9307, 9308];
const names = ["ProbeA", "ProbeB"];
const peers = [];

for (let i = 0; i < 2; i++) {
  const p = new Peer(ports[i], names[i]);
  await p.start({ wipe: true });
  await p.signUp(names[i]);
  peers.push(p);
}
const [alice, bob] = peers;

const domHas = (p, needle) => p.eval(
  `document.body.textContent.includes(${JSON.stringify(needle)}) || null`);

try {
  // A joined room shows its composer: the address no longer says which room
  // is open (it stays /app), and a deployed instance has no __awful handle.
  const inRoom = (p) => p.eval(`!!document.querySelector('form textarea') || null`);

  // Alice creates a room through the UI only.
  await alice.waitFor("create form", () => alice.fill("Room name (optional)", "probe"));
  await alice.waitFor("room created", async () => {
    await alice.clickText("Create room");
    return alice.eval(`/Room created/.test(document.body.innerText) || null`);
  });
  // The permanent link, folded away under the short code.
  const link = await alice.waitFor("invitation link", async () => {
    const shown = await alice.eval(
      `document.querySelector('input[aria-label="Invitation link"]')?.value || null`);
    if (!shown) await alice.clickText("Permanent link");
    return shown;
  });
  await alice.waitFor("room entered", async () => {
    await alice.clickText("Join room");
    return inRoom(alice);
  });
  // Only the secret's tail, to tell this run's messages apart: the log may
  // be kept, and the link is the room.
  const code = link.slice(-6);
  console.log("room joined by alice");

  // Bob joins by pasting the link, the way the app asks to.
  await bob.waitFor("join field", () => bob.fill("Paste a link or short code", link));
  await bob.waitFor("room joined", async () => {
    await bob.fill("Paste a link or short code", link);
    await bob.clickText("Join room");
    return inRoom(bob);
  });

  // Wait until each side counts 2 members and reports a connected peer.
  const meshed = (p) => p.eval(
    `/1 peer/.test(document.body.textContent) ? true : null`);
  await alice.waitFor("alice meshed", () => meshed(alice), { timeout: 60000 });
  await bob.waitFor("bob meshed", () => meshed(bob), { timeout: 60000 });
  check.ok(true, "both peers report a connected peer (presence works)");

  // Timed delivery, several rounds.
  const latencies = [];
  for (let i = 1; i <= 5; i++) {
    const text = `probe-msg-${i}-${code}`;
    const t0 = Date.now();
    await alice.say(text);
    const arrived = await bob.waitFor(`msg ${i} on bob`, () => domHas(bob, text),
      { timeout: 30000, interval: 250 }).then(() => true).catch(() => false);
    const dt = Date.now() - t0;
    latencies.push({ i, arrived, ms: arrived ? dt : ">30000" });
    console.log(`msg ${i}: arrived=${arrived} in ${dt}ms`);
  }
  const failed = latencies.filter((l) => !l.arrived);
  const slow = latencies.filter((l) => l.arrived && l.ms > 5000);
  check.ok(failed.length === 0, "every message arrived within 30s", latencies);
  check.ok(slow.length === 0, "no message took over 5s", latencies);

  // Reverse direction.
  const rt = `probe-reverse-${code}`;
  const t0 = Date.now();
  await bob.say(rt);
  const revArrived = await alice.waitFor("reverse msg", () => domHas(alice, rt),
    { timeout: 30000, interval: 250 }).then(() => true).catch(() => false);
  check.ok(revArrived, `reverse direction arrived (${Date.now() - t0}ms)`);

  check.finish();
} finally {
  await closeAll(peers);
}
