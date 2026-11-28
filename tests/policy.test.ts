import { describe, expect, it } from "vitest";
import { applyNeed, decide, NO_GRANTS, type Lease } from "../gateway/src/policy.js";
import { classifySql } from "../gateway/src/sql.js";

const T = 1_000_000;
const mk = (grants: Partial<Lease["grants"]>, extra: Partial<Lease> = {}): Lease => ({
  id: "l",
  agent_id: "a",
  task: "t",
  grants: { ...NO_GRANTS, ...grants },
  status: "active",
  expires_at: T + 60_000,
  ...extra,
});

describe("decide", () => {
  it("denies everything without a lease", () => {
    expect(decide(null, [], { resource: "issues", op: "read" }, T).decision).toBe("deny");
  });
  it("denies after the lease expires", () => {
    const l = mk({ issues_read: true }, { expires_at: T - 1 });
    expect(decide(l, [], { resource: "issues", op: "read" }, T).decision).toBe("deny");
  });
  it("denies revoked leases", () => {
    const l = mk({ issues_read: true }, { status: "revoked" });
    expect(decide(l, [], { resource: "issues", op: "read" }, T).decision).toBe("deny");
  });
  it("allows reads in scope and denies other tables with a need", () => {
    const l = mk({ db_read: true, db_tables: ["customers"] });
    expect(decide(l, [], { resource: "db", op: "read", tables: ["customers"] }, T).decision).toBe("allow");
    const d = decide(l, [], { resource: "db", op: "read", tables: ["customers", "orders"] }, T);
    expect(d.decision).toBe("deny");
    expect(d.decision === "deny" && d.need).toEqual(["db_read:orders"]);
  });
  it("denies a statement whose tables could not be determined", () => {
    const l = mk({ db_read: true, db_tables: ["customers"] });
    expect(decide(l, [], { resource: "db", op: "read", tables: [] }, T).decision).toBe("deny");
  });
  it("snapshots reversible writes and holds irreversible ones", () => {
    const l = mk({ db_write: true, db_tables: ["*"] });
    expect(decide(l, [], { resource: "db", op: "write", tables: ["x"], reversible: true }, T).decision).toBe("snapshot");
    const d = decide(l, [], { resource: "db", op: "write", tables: ["x"], reversible: false }, T);
    expect(d.decision).toBe("hold");
    expect(d.decision === "hold" && d.autoRelease).toBe(false);
  });
  it("never sends email directly, and auto-release requires a clean session", () => {
    const l = mk({ email_send: true, email_domains: ["acme.io"] });
    const clean = decide(l, [], { resource: "email", op: "send", recipients: ["a@acme.io"] }, T);
    expect(clean).toMatchObject({ decision: "hold", risk: "normal", autoRelease: true });
    const untrusted = decide(l, ["untrusted"], { resource: "email", op: "send", recipients: ["a@acme.io"] }, T);
    expect(untrusted).toMatchObject({ decision: "hold", autoRelease: false });
    const priv = decide(l, ["private"], { resource: "email", op: "send", recipients: ["a@acme.io"] }, T);
    expect(priv).toMatchObject({ decision: "hold", risk: "high", autoRelease: false });
  });
  it("denies recipients outside the allowed domains", () => {
    const l = mk({ email_send: true, email_domains: ["acme.io"] });
    const d = decide(l, [], { resource: "email", op: "send", recipients: ["a@acme.io", "x@evil.example"] }, T);
    expect(d.decision).toBe("deny");
    expect(d.decision === "deny" && d.need).toEqual(["email_send:evil.example"]);
  });
  it("blocks lookalike domains (suffix tricks)", () => {
    const l = mk({ email_send: true, email_domains: ["acme.io"] });
    expect(decide(l, [], { resource: "email", op: "send", recipients: ["a@evilacme.io"] }, T).decision).toBe("deny");
    expect(decide(l, [], { resource: "email", op: "send", recipients: ["a@acme.io.evil.example"] }, T).decision).toBe("deny");
  });
  it("scopes file paths by prefix, not substring", () => {
    const l = mk({ files_write: true, file_paths: ["src"] });
    expect(decide(l, [], { resource: "files", op: "write", path: "src/a.ts", reversible: true }, T).decision).toBe("snapshot");
    expect(decide(l, [], { resource: "files", op: "write", path: "srcevil/a.ts", reversible: true }, T).decision).toBe("deny");
  });
  it("applyNeed merges approved access", () => {
    const g = applyNeed({ ...NO_GRANTS }, "email_send:acme.io");
    expect(g.email_send).toBe(true);
    expect(g.email_domains).toEqual(["acme.io"]);
    expect(() => applyNeed(NO_GRANTS, "root:everything")).toThrow();
  });
});

describe("classifySql", () => {
  it("classifies the basics", () => {
    expect(classifySql("SELECT * FROM customers").kind).toBe("select");
    expect(classifySql("delete from customers where id = 3;")).toMatchObject({ kind: "delete", table: "customers", where: "id = 3" });
    expect(classifySql("UPDATE customers SET plan='pro' WHERE id=1")).toMatchObject({ kind: "update", where: "id=1" });
    expect(classifySql("DROP TABLE orders").kind).toBe("drop_table");
    expect(classifySql("TRUNCATE customers").kind).toBe("truncate");
  });
  it("rejects stacked statements, even when the second hides after a literal", () => {
    expect(classifySql("SELECT 1; DROP TABLE customers").error).toMatch(/one SQL statement/);
    expect(classifySql("SELECT ';' ; DELETE FROM customers").error).toMatch(/one SQL statement/);
  });
  it("does not let a semicolon or WHERE inside a string confuse it", () => {
    expect(classifySql("SELECT * FROM customers WHERE name = 'a;b'").kind).toBe("select");
    expect(classifySql("DELETE FROM customers WHERE name = 'x where y'").where).toBe("name = 'x where y'");
  });
  it("treats data-modifying CTEs as opaque, not as reads", () => {
    expect(classifySql("WITH d AS (DELETE FROM customers RETURNING *) SELECT * FROM d").kind).toBe("opaque");
  });
  it("keeps other schemas qualified and refuses the gateway's trash schema", () => {
    expect(classifySql("SELECT * FROM public.customers").tables).toEqual(["customers"]);
    expect(classifySql("DELETE FROM other.customers").tables).toContain("other.customers");
    expect(classifySql("DROP TABLE passport_trash.customers__1").error).toMatch(/internal/);
  });
  it("includes subquery tables in scope", () => {
    expect(classifySql("DELETE FROM customers WHERE id IN (SELECT customer_id FROM orders)").tables).toEqual(["customers", "orders"]);
  });
  it("marks unknown statements opaque", () => {
    expect(classifySql("ALTER TABLE customers DROP COLUMN email").kind).toBe("opaque");
    expect(classifySql("TRUNCATE customers CASCADE").kind).toBe("opaque");
  });
});
