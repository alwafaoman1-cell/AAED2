import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeEmptyDoc, salesStore } from "@/lib/salesStore";

const mocks = vi.hoisted(() => ({
  tenant: vi.fn(),
  peek: vi.fn(),
  from: vi.fn(),
  write: vi.fn(),
  single: vi.fn(),
}));

vi.mock("@/lib/numberingSettings", () => ({ resolveSeriesByPrefix: () => null }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: mocks.tenant }));
vi.mock("@/lib/invoiceNumberCorrection", () => ({}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: mocks.peek, from: mocks.from },
}));

const tenant = "40000000-1240-4310-8000-000000000101";
const customer = "40000000-1240-4310-8000-000000000102";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tenant.mockResolvedValue(tenant);
  mocks.peek.mockResolvedValue({ data: "QT-2026-00010", error: null });
  mocks.from.mockReturnValue({ upsert: mocks.write });
  mocks.write.mockReturnValue({ select: () => ({ single: mocks.single }) });
  mocks.single.mockResolvedValue({ data: { doc_type: "quote", doc_number: "QT-2026-00011", status: "draft", items: [] }, error: null });
});

describe("saving quotes with a confirmed reference", () => {
  it("submits an automatic request and uses the number returned at save time", async () => {
    const quote = { ...makeEmptyDoc("quote"), number: "QT-2026-00008", customerId: customer, customerName: "Test customer" };
    const saved = await salesStore.saveDraft(quote, { allocateQuoteNumber: true });
    expect(mocks.peek).toHaveBeenCalledWith("peek_next_sales_quote_number");
    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({
      id: quote.id, tenant_id: tenant, doc_type: "quote", doc_number: "", customer_id: customer,
    }));
    expect(saved.number).toBe("QT-2026-00011");
  });

  it("blocks input intended for the allocator when the database has not been upgraded", async () => {
    const error = { code: "PGRST202" };
    mocks.peek.mockResolvedValue({ error });
    await expect(salesStore.saveDraft(makeEmptyDoc("quote"), { allocateQuoteNumber: true })).rejects.toEqual(error);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("never writes into a new tenant after the preferred number was read", async () => {
    mocks.tenant.mockResolvedValueOnce(tenant).mockResolvedValueOnce(customer);
    await expect(salesStore.saveDraft(makeEmptyDoc("quote"), { allocateQuoteNumber: true }))
      .rejects.toThrow("SALES_DOCUMENT_TENANT_CHANGED");
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("retains an explicitly entered quote number", async () => {
    const quote = { ...makeEmptyDoc("quote"), number: "CUSTOM-88" };
    await salesStore.saveDraft(quote);
    expect(mocks.peek).not.toHaveBeenCalled();
    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ doc_number: "CUSTOM-88" }));
  });
});

