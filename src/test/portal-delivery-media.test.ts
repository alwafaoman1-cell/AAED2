import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSignatureMediaHandler } from "../../supabase/functions/vehicle-entry-signature-media/handler";
import { readPortalDeliveryPhotos } from "@/lib/vehicleSignatureMedia";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));

const origin = "https://example.supabase.co";
const token = "a".repeat(64), session = "b".repeat(64);
const uuid = (n: number) => `11111111-1111-4111-8111-11111111111${n}`;
const entry = uuid(1), handover = uuid(2), claim = uuid(3);
const path = `claims/${claim}/delivery/170000-abc.webp`;
const signedUrl = (path: string) => `${origin}/storage/v1/object/sign/insurance-docs/${path}?token=short-lived`;
const access = { purpose: "delivery", portal_token: token, portal_session: session, entry_id: entry, handover_id: handover };
const scope = { tenant_id: uuid(4), entry_id: entry, handover_id: handover, claim_id: claim, paths: [path] };

function setup(initial: unknown = scope, current: unknown = initial) {
  const rpc = vi.fn().mockResolvedValueOnce({ data: initial }).mockResolvedValue({ data: current });
  const sign = vi.fn(async (path: string) => ({ data: { signedUrl: signedUrl(path) } }));
  const storage = vi.fn(() => ({ createSignedUrl: sign }));
  const from = vi.fn();
  const env = (name: string) => name === "SUPABASE_URL" ? origin : name === "SUPABASE_SERVICE_ROLE_KEY" ? "synthetic" : "";
  const handler = createSignatureMediaHandler(() => ({ rpc, storage: { from: storage }, from }), env);
  const call = (body: unknown = access) => handler(new Request("https://local.test/media", { method: "POST", body: JSON.stringify(body) }));
  return { rpc, storage, sign, from, call };
}

beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("window", { location: { hostname: "example.test" } });
  vi.stubEnv("VITE_SUPABASE_URL", origin);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("final handover photos", () => {
  it("uses twice-checked handover scope and signs only distinct delivery images for that claim", async () => {
    const second = path.replace("abc.webp", "xyz.jpg");
    const test = setup({ ...scope, paths: [
      path, signedUrl(path), `${origin}/storage/v1/object/public/insurance-docs/${second}`,
      path.replace(claim, uuid(7)), path.replace("/delivery/", "/receiver_id/"), path.replace("/delivery/", "/satisfaction/"),
      signedUrl(path).replace(origin, "https://outside.invalid"), signedUrl(path).replace("insurance-docs", "another-bucket"),
      path.replace("delivery/", "delivery/../receiver_id/"), path.replace("delivery/", "delivery/%2e%2e/receiver_id/"),
      path.replace(".webp", ".svg"), path.replace(".webp", ".pdf"), "data:image/png;base64,AA==",
    ] });
    invoke.mockImplementationOnce(async (_name, { body }) => {
      const response = await test.call({ ...body, paths: [path.replace("abc", "client-supplied")] });
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      return { data: await response.json(), error: null };
    });
    const photos = await readPortalDeliveryPhotos(token, session, entry, handover);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("vehicle-entry-signature-media", { body: access });
    expect(photos.map(item => item.url)).toEqual([signedUrl(path), signedUrl(second)]);
    expect(test.rpc).toHaveBeenCalledTimes(2);
    expect(test.rpc).toHaveBeenCalledWith("customer_vehicle_portal_delivery_media_scope", {
      p_token: token, p_session: session, p_entry_id: entry, p_handover_id: handover,
    });
    expect(test.storage.mock.calls).toEqual([["insurance-docs"], ["insurance-docs"]]);
    expect(test.sign.mock.calls).toEqual([[path, 60], [second, 60]]);
    expect(test.from).not.toHaveBeenCalled();
  });

  it("does not fall through to intake photos for missing, invalid or mixed identifiers", async () => {
    const test = setup();
    for (const handover_id of [undefined, null, "", "invalid"]) {
      expect((await test.call({ ...access, handover_id })).status).toBe(403);
    }
    expect((await test.call({ ...access, revision: 3 })).status).toBe(403);
    expect(test.rpc).not.toHaveBeenCalled(); expect(test.sign).not.toHaveBeenCalled();
  });

  it("denies mismatches before signing and withholds links if the session or scope changes", async () => {
    for (const wrong of [null, { ...scope, entry_id: uuid(8) }, { ...scope, handover_id: uuid(9) }]) {
      const test = setup(wrong);
      expect((await test.call()).status).toBe(403); expect(test.sign).not.toHaveBeenCalled();
    }
    for (const changed of [null, { ...scope, paths: [] }, { ...scope, tenant_id: uuid(9) }, { ...scope, claim_id: uuid(8) }]) {
      const test = setup(scope, changed);
      const response = await test.call();
      expect(response.status).toBe(403); expect(await response.text()).not.toContain("short-lived");
    }
  });

  it("allows empty delivery photos only with matching visit and handover", async () => {
    const test = setup({ ...scope, claim_id: null, paths: [] });
    const data = await (await test.call()).json();
    invoke.mockResolvedValueOnce({ data });
    expect(await readPortalDeliveryPhotos(token, session, entry, handover)).toEqual([]);
    expect(test.sign).not.toHaveBeenCalled();
    for (const wrong of [{ media: [], unavailable_count: 0 }, { ...data, handover_id: uuid(8) }, { ...data, entry_id: uuid(9) },
      { ...data, unavailable_count: 1 }, { ...data, media: [{ id: "x", category: "delivery", url: "https://other.invalid/file.jpg" }] }]) {
      invoke.mockResolvedValueOnce({ data: wrong });
      await expect(readPortalDeliveryPhotos(token, session, entry, handover)).rejects.toThrow("delivery_media_unavailable");
    }
  });
});
