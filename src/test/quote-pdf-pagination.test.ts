// @vitest-environment jsdom
import { A4_PIXELS, preparePagedPdfDocument } from "@/lib/pdfDocumentRenderer";

const pageHeight = A4_PIXELS.portrait.height;

function quoteDocument(rowCount: number, headingHeight = 200) {
  const doc = document.implementation.createHTMLDocument("Quote");
  const rows = Array.from({ length: rowCount }, (_, i) => `<tr><td>${i + 1}</td></tr>`).join("");
  doc.body.innerHTML = `<main class="page" data-pdf-fixed-form="sales-quote">
    <header data-pdf-continuation-header data-height="100">QT-TEST <span data-pdf-page-number></span></header>
    <div data-height="${headingHeight}">Quote QT-TEST</div>
    <table><thead><tr><th>Price</th></tr></thead><tbody>${rows}</tbody></table>
    <div data-pdf-keep-together data-height="300">Totals and approval</div>
  </main>`;
  return doc;
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.isConnected && this.classList.contains("page") ? pageHeight : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (!this.isConnected || !this.classList.contains("page")) return 0;
    const contentHeight = Array.from(this.children).reduce((height, block) =>
      height + (block instanceof HTMLTableElement
        ? 50 + block.tBodies[0].rows.length * 100
        : Number(block.getAttribute("data-height") || 0)),
    0);
    return Math.max(pageHeight, contentHeight);
  });
});
afterEach(() => vi.restoreAllMocks());

describe("quote pagination", () => {
  it("mounts pages before measuring, repeats the price header and keeps row order", () => {
    const doc = quoteDocument(23);
    const pages = preparePagedPdfDocument(doc, "portrait");
    expect(pages.map((page) => page.querySelectorAll("tbody tr").length)).toEqual([8, 9, 6]);
    expect(pages.map((page) => page.querySelector("thead")?.textContent)).toEqual(["Price", "Price", "Price"]);
    expect(pages.map((page) => page.querySelector("[data-pdf-page-number]")?.textContent)).toEqual([undefined, "2", "3"]);
    expect(Array.from(doc.querySelectorAll("tbody td"), (cell) => +cell.textContent!)).toEqual(
      Array.from({ length: 23 }, (_, i) => i + 1),
    );
    expect(pages.at(-1)?.querySelector("[data-pdf-keep-together]")?.textContent).toBe("Totals and approval");
    expect(doc.querySelectorAll(".page")).toHaveLength(3);
    expect(preparePagedPdfDocument(doc, "portrait")).toEqual(pages);
  });

  it("keeps ordinary quotes on one page and moves a table that cannot start below the heading", () => {
    expect(preparePagedPdfDocument(quoteDocument(4), "portrait")).toHaveLength(1);
    const pages = preparePagedPdfDocument(quoteDocument(4, 1100), "portrait");
    expect(pages).toHaveLength(2);
    expect(pages[0].querySelector("table")).toBeNull();
    expect(pages[1].querySelectorAll("tbody tr")).toHaveLength(4);
    expect(pages[1].querySelector("thead")?.textContent).toBe("Price");
    expect(pages[1].querySelector("[data-pdf-page-number]")?.textContent).toBe("2");
  });

  it("carries the final priced row onto the continuation with the totals", () => {
    const pages = preparePagedPdfDocument(quoteDocument(24), "portrait");
    expect(pages.map((page) => page.querySelectorAll("tbody tr").length)).toEqual([8, 9, 6, 1]);
    expect(pages[3].querySelector("thead")?.textContent).toBe("Price");
    expect(pages[3].querySelector("tbody td")?.textContent).toBe("24");
    expect(pages[3].querySelector("[data-pdf-keep-together]")?.textContent).toBe("Totals and approval");
  });
});

