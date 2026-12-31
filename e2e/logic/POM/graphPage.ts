/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable no-await-in-loop */
import { Download, Locator, Response, expect } from "@playwright/test";
import type { FalkorDBCanvas, TwoDViewportState } from "@falkordb/canvas";
import {
  pollForElementContent,
  waitForElementToBeVisible,
  waitForElementToNotBeVisible,
  interactWhenVisible,
  waitForElementToBeEnabled,
  waitForURL,
} from "@/e2e/infra/utils";
import BasePage from "@/e2e/infra/ui/basePage";
import urls from "../../config/urls.json";

export type Element = "Node" | "Relation";

/** Matches the requests that expand a node of `graphName`. */
export const isNodeExpansionUrl = (graphName: string) => (url: URL): boolean =>
  url.pathname.startsWith(`/api/graph/${encodeURIComponent(graphName)}/`) && url.searchParams.has("expansionLimit");

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ElementLabel = "Relationships" | "Labels";

export type Type = "Graph" | "Role" | "Type" | "Model" | "Theme" | "Query";

export type UploadMode = "dump" | "csv" | "cypher";

export interface RelationshipStyle {
  color: string;
  width: number;
  fontSize: number;
  arrowSize: number;
}

type NodeScreenPosition = {
  id: number;
  screenX: number;
  screenY: number;
  isVisible: boolean;
};

export default class GraphPage extends BasePage {
  public get graphPage(): Locator {
    return this.page.getByTestId("graphPage");
  }

  public get memoryValue(): Locator {
    return this.page.getByRole("button", { name: "Memory:" }).locator("..").locator("h2");
  }

  public get memoryLoadingIndicator(): Locator {
    return this.page.getByRole("button", { name: "Memory:" }).locator("..").locator("svg.animate-spin");
  }

  // CREATE
  public get create(): Locator {
    return this.page.getByTestId("createGraph");
  }

  public get insertInput(): Locator {
    return this.page.getByTestId("createGraphInput");
  }

  public get createConfirm(): Locator {
    return this.page.getByTestId("createGraphConfirm");
  }

  public get createCancel(): Locator {
    return this.page.getByTestId("createGraphCancel");
  }

  // DELETE
  public get deleteBtn(): Locator {
    return this.page.getByTestId("deleteGraph");
  }

  public get deleteConfirm(): Locator {
    return this.page.getByTestId("deleteGraphConfirm");
  }

  public get deleteCancel(): Locator {
    return this.page.getByTestId("deleteGraphCancel");
  }

  // EXPORT
  public get exportBtn(): Locator {
    return this.page.getByTestId("exportGraph");
  }

  public get exportConfirm(): Locator {
    return this.page.getByTestId("exportGraphConfirm");
  }

  public get exportCancel(): Locator {
    return this.page.getByTestId("exportGraphCancel");
  }

  // UPLOAD
  public get uploadBtn(): Locator {
    return this.page.getByTestId("uploadGraph");
  }

  public get uploadConfirm(): Locator {
    return this.page.getByTestId("uploadGraphConfirm");
  }

  public get uploadCancel(): Locator {
    return this.page.getByTestId("uploadGraphCancel");
  }

  public get removeSelectedCypherFileButton(): Locator {
    return this.page.getByRole("button", { name: "Remove selected Cypher file" });
  }

  public get uploadDialog(): Locator {
    return this.page.getByRole("dialog", { name: "Upload Data", exact: true });
  }

  public get uploadFileInput(): Locator {
    return this.uploadDialog.locator('input[type="file"]');
  }

  public get uploadFilePreview(): Locator {
    return this.uploadDialog.locator(".monaco-editor");
  }

  public get uploadViewFile(): Locator {
    return this.uploadDialog.getByRole("button", { name: /Preview selected (Cypher|CSV) file/ });
  }

  public get uploadHidePreview(): Locator {
    return this.uploadDialog.getByRole("button", { name: "Hide preview" });
  }

  public async getUploadPreviewContent(): Promise<string | undefined> {
    return this.uploadDialog.evaluate(dialog => {
      const monaco = (window as unknown as { monaco?: typeof import("monaco-editor") }).monaco;
      return monaco?.editor.getEditors()
        .find(editor => dialog.contains(editor.getContainerDomNode()))
        ?.getValue();
    });
  }

  public get loadCsvTabTrigger(): Locator {
    return this.page.getByRole("tab", { name: "Load CSV" });
  }

  public get csvUploadTempConfirm(): Locator {
    return this.page.getByTestId("uploadCsvTempConfirm");
  }

  public get loadCsvRunConfirm(): Locator {
    return this.page.getByTestId("loadCsvRunConfirm");
  }

  public get loadCsvQueryEditor(): Locator {
    return this.page.getByTestId("loadCsvQuery");
  }

  public get loadCsvWithHeadersCheckbox(): Locator {
    return this.page.locator("#loadCsvWithHeaders");
  }

  public uploadTabTrigger(mode: UploadMode): Locator {
    const labels: Record<UploadMode, string> = { dump: "Restore", csv: "Load CSV", cypher: "Cypher batch" };
    return this.page.getByRole("tab", { name: labels[mode] });
  }

  public get uploadGraphToolbarTrigger(): Locator {
    return this.page.getByTestId("uploadGraphToolbarTrigger");
  }

  // RELOAD
  public get reloadList(): Locator {
    return this.page.getByTestId("reloadGraphsList");
  }

  // SELECT
  public get select(): (type?: Type) => Locator {
    return (type: Type = "Graph") => this.page.getByTestId(`select${type}`);
  }

  public get selectItem(): (type: Type, id: string) => Locator {
    return (type: Type, id: string) =>
      this.page.getByTestId(`select${type}${id}`);
  }

  // SEARCH
  public get search(): (type?: Type) => Locator {
    return (type: Type = "Graph") => this.page.getByTestId(`${type}Search`);
  }

  /** Shown while opening the graph list refreshes it. */
  public get graphListLoading(): Locator {
    return this.page.getByTestId("GraphSearchLoading");
  }

  // MANAGE
  public get manage(): Locator {
    return this.page.getByTestId("manageGraphs");
  }

  public get graphListRows(): Locator {
    return this.page.getByTestId("queryList").locator(":scope > li");
  }

  public get graphListPageButton(): (pageNumber: number) => Locator {
    return (pageNumber: number) => this.page.getByRole("button", { name: `Page ${pageNumber}`, exact: true });
  }

  async useAlphabeticalGraphOrder(): Promise<void> {
    await this.page.addInitScript(() => localStorage.setItem("graphsSortOrder", "a-z"));
  }

  async pressKey(key: string): Promise<void> {
    await this.page.keyboard.press(key);
  }

  /** Blurs the graph search, then focuses it again without a key press (as when the window regains focus). */
  async blurAndRefocusSearch(): Promise<void> {
    const search = this.search();
    await search.blur();
    await expect(search).not.toBeFocused();
    await search.focus();
  }

  public get manageContent(): Locator {
    return this.page.getByTestId("manageContent");
  }

  /** A column header of the Manage Graphs table, by its visible name. */
  public manageTableHeader(name: string): Locator {
    return this.page
      .getByTestId("manageContent")
      .getByRole("columnheader", { name, exact: true });
  }

  // TABLE
  public get tableCheckbox(): Locator {
    return this.page.getByTestId("tableGraphsCheckbox");
  }

  public get tableRowByName(): (name: string) => Locator {
    return (name: string) =>
      this.page.getByTestId(`tableRowGraphs${name}`);
  }

  public get tableCheckboxByName(): (name: string) => Locator {
    return (name: string) =>
      this.page.getByTestId(`tableCheckboxGraphs${name}`);
  }

  public get editButton(): Locator {
    return this.page.getByTestId("editButtonGraphs");
  }

  public get input(): Locator {
    return this.page.getByTestId("inputGraphs");
  }

  public get saveButton(): Locator {
    return this.page.getByTestId("saveButtonGraphs");
  }

  public get cancelButton(): Locator {
    return this.page.getByTestId("cancelGraphButton");
  }

  // CANVAS TOOLBAR - SEARCH
  public get elementCanvasSearch(): Locator {
    return this.page.getByTestId("elementCanvasSearchGraph");
  }

  public get elementCanvasSuggestionList(): Locator {
    return this.page.getByTestId("elementCanvasSuggestionsListGraph");
  }

  public get elementCanvasSuggestionByName(): (name: string) => Locator {
    return (name: string) =>
      this.page.getByTestId(`elementCanvasSuggestionGraph${name}`);
  }

  // Options only: the virtualized list also renders placeholder `li` rows.
  public get elementCanvasSuggestions(): Locator {
    return this.elementCanvasSuggestionList.getByRole("option");
  }

  public get elementCanvasSelectedSuggestion(): Locator {
    return this.elementCanvasSuggestionList.getByRole("option", { selected: true });
  }

  // ADD
  public get elementCanvasAdd(): Locator {
    return this.page.getByTestId("elementCanvasAddGraph");
  }

  public get elementCanvasAddNode(): Locator {
    return this.page.getByTestId("elementCanvasAddNodeGraph");
  }

  public get elementCanvasAddEdge(): Locator {
    return this.page.getByTestId("elementCanvasAddEdgeGraph");
  }

  // VISIBILITY
  public get elementCanvasShowAll(): Locator {
    return this.page.getByTestId("elementCanvasShowAllGraph");
  }

  /** The toggle that opens and closes the Search & Filter panel (desktop only). */
  public get searchAndFilterToggle(): Locator {
    // `Button` turns its `title` prop into an aria-label, not a title attribute.
    return this.page.getByLabel(/(Open|Close) Search & Filter/);
  }

  async clickSearchAndFilterToggle(): Promise<void> {
    await interactWhenVisible(this.searchAndFilterToggle, (el) => el.click(), "search & filter toggle");
  }

  async clickShowAll(): Promise<void> {
    await interactWhenVisible(this.elementCanvasShowAll, (el) => el.click(), "show all");
  }

  /** How many elements the canvas is actually drawing. */
  async getVisibleElementCounts(): Promise<{ nodes: number; links: number }> {
    return this.page.evaluate(() => {
      const data = (window as any).graph?.() ?? { nodes: [], links: [] };
      const shown = (elements: { visible?: boolean }[]) =>
        elements.filter((element) => element.visible !== false).length;

      return { nodes: shown(data.nodes ?? []), links: shown(data.links ?? []) };
    });
  }

  /** The style each canvas link is drawn with, read without waiting out the force simulation. */
  async readRelationshipStyles(relationship: string): Promise<RelationshipStyle[]> {
    return this.page.evaluate((type) => {
      const links: (RelationshipStyle & { relationship: string })[] = (window as any).graph?.()?.links ?? [];
      return links
        .filter((link) => link.relationship === type)
        .map(({ color, width, fontSize, arrowSize }) => ({ color, width, fontSize, arrowSize }));
    }, relationship);
  }

  async readNodeStyles(): Promise<{ id: number; color: string; size: number }[]> {
    return (await this.readNodesScreenPositions()).map(({ id, color, size }) => ({ id, color, size }));
  }

  // DELETE ELEMENT
  public get deleteElement(): (type?: Element | "Graph") => Locator {
    return (type: Element | "Graph" = "Graph") =>
      this.page.getByTestId(`deleteElement${type}`);
  }

  public get deleteElementConfirm(): Locator {
    return this.page.getByTestId("deleteElementConfirmGraph");
  }

  public get deleteElementCancel(): Locator {
    return this.page.getByTestId("deleteElementCancelGraph");
  }

  // LABELS
  public get labelsButtonByName(): (label: ElementLabel, name: string) => Locator {
    return (label: ElementLabel, name: string) =>
      this.page.getByTestId(`Graph${label}Button${name}`);
  }

  // CANVAS CONTROLS
  public get animationControl(): Locator {
    return this.page.getByTestId("animationControl");
  }

  public get dimControl(): Locator {
    return this.page.getByTestId("dimControl");
  }

  public get dimContainer(): Locator {
    return this.page.getByTestId("dimContainer");
  }

  public dimensionControl(dimension: "2d" | "3d"): Locator {
    return this.page.getByTestId(`dimensionControl-${dimension}`);
  }

  public get graphCanvasWrapper(): Locator {
    return this.page.getByTestId("graphCanvasWrapper");
  }

  public get pinControl(): Locator {
    return this.page.getByTestId("pinControl");
  }

  public get zoomInControl(): Locator {
    return this.page.getByTestId("zoomInControl");
  }

  public get zoomOutControl(): Locator {
    return this.page.getByTestId("zoomOutControl");
  }

  public get centerControl(): Locator {
    return this.page.getByTestId("centerControl");
  }

  // COUNT
  public get nodesCount(): Locator {
    return this.page.getByTestId("nodesCount");
  }

  public get propertyKeysCount(): Locator {
    return this.page.getByTestId("propertyKeysCount");
  }

  public graphInfoLabel(name: string): Locator {
    return this.page.getByTestId(`graphInfo${name}Node`);
  }

  public get nodesCountLoader(): Locator {
    return this.page.getByTestId("nodesCountLoader");
  }

  public get edgesCount(): Locator {
    return this.page.getByTestId("edgesCount");
  }

  public get edgesCountLoader(): Locator {
    return this.page.getByTestId("edgesCountLoader");
  }

  // CANVAS TOOLTIP
  public get nodeCanvasToolTip(): Locator {
    return this.page.locator("div[class*='float-tooltip-kap']");
  }

  // CANVAS
  public get canvasElement(): Locator {
    return this.page.locator("falkordb-canvas").locator("canvas").first();
  }

  // TOAST
  public get toast(): Locator {
    return this.page.getByTestId("toast");
  }

  public get errorToast(): Locator {
    return this.page.getByTestId("toast-destructive");
  }

  private get errorToastGoToSettingsButton(): Locator {
    return this.errorToast.getByRole("button", { name: "Go to Settings", exact: true });
  }

  public get toastUnDoButton(): Locator {
    return this.page.getByTestId("toast").getByRole("button", { name: "Undo" });
  }

  /**
   * Wait for the canvas engine to report "stopped" and for the fit that follows it.
   * The canvas schedules that fit (its `zoomToFitDelay`, 50 ms) no later than it
   * reports "stopped", and it would undo a zoom or move a node about to be clicked.
   * A page timer of the same length started afterwards fires after it.
   */
  async waitForCanvasAnimationToEnd(timeout = 4500): Promise<void> {
    const canvasContainer = this.page.locator("falkordb-canvas");
    const canvasCount = await canvasContainer.count();

    if (canvasCount === 0) {
      return;
    }

    await this.canvasElement.waitFor({ state: "attached", timeout: 10000 });

    await expect(this.canvasElement, `Canvas animation did not stop within ${timeout}ms`)
      .toHaveAttribute("data-engine-status", "stopped", { timeout });
    await this.page.evaluate(() => new Promise<void>((resolve) => {
      setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())), 50);
    }));
  }

  async getCanvasScaling(): Promise<{ scaleX: number; scaleY: number }> {
    const { scaleX, scaleY } = await this.canvasElement.evaluate(
      (canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext("2d");
        const transform = ctx?.getTransform();
        return {
          scaleX: transform?.a || 1,
          scaleY: transform?.d || 1,
        };
      }
    );
    return { scaleX, scaleY };
  }

  async waitForScaleToStabilize(
    threshold = 0.01,
    stableCycles = 5,
    timeout = 3000
  ) {
    let lastScale = await this.getCanvasScaling();
    let stableCount = 0;
    const start = Date.now();
    while (Date.now() - start < timeout) {
      await new Promise((res) => {
        setTimeout(res, 100);
      });
      const currentScale = await this.getCanvasScaling();
      if (
        Math.abs(currentScale.scaleX - lastScale.scaleX) < threshold &&
        Math.abs(currentScale.scaleY - lastScale.scaleY) < threshold
      ) {
        stableCount += 1;
        if (stableCount >= stableCycles) return;
      } else {
        stableCount = 0;
      }
      lastScale = currentScale;
    }
    throw new Error("Scale did not stabilize within timeout");
  }

  async waitForGraphNodeUpdate(
    predicate: { label: string; notColor: string; nodeId?: string },
    timeout = 15000
  ): Promise<any> {
    const result = await this.page.waitForFunction(
      ({ key, label, notColor, nodeId }) => {
        const data = (window as any)[key]?.();
        if (!data) return null;
        const allNodes = data.nodes || data.elements?.nodes || [];
        const node = allNodes.find((n: any) => {
          if (nodeId && String(n.id) !== String(nodeId)) return false;
          return n.labels?.includes(label);
        });
        if (node && typeof node.color === "string" && node.color && node.color !== notColor) {
          return { color: node.color, labels: node.labels };
        }
        return null;
      },
      { key: "graph", ...predicate },
      { timeout }
    );
    return result.jsonValue();
  }

  async getNodesScreenPositions(): Promise<any[]> {
    await this.waitForCanvasAnimationToEnd();
    return this.readNodesScreenPositions();
  }

  /** Positions without waiting out the force simulation. */
  async readNodesScreenPositions(): Promise<any[]> {
    await this.page.waitForTimeout(500);

    await this.page.waitForFunction(
      (key) => {
        const data = (window as any)[key]?.();
        return (data && ((Array.isArray(data.nodes) && data.nodes.length > 0) ||
          (data.elements && Array.isArray(data.elements.nodes) && data.elements.nodes.length > 0)));
      },
      "graph",
      { timeout: 20000 }
    );

    return this.snapshotNodesScreenPositions();
  }

  protected async snapshotNodesScreenPositions(): Promise<NodeScreenPosition[]> {
    const canvasInfo = await this.canvasElement.evaluate((canvasElement: HTMLCanvasElement) => {
      if (!canvasElement) return null;
      const rect = canvasElement.getBoundingClientRect();
      const ctx = canvasElement.getContext("2d");
      const transform = ctx?.getTransform();
      return {
        width: canvasElement.width,
        height: canvasElement.height,
        clientWidth: rect.width,
        clientHeight: rect.height,
        left: rect.left,
        top: rect.top,
        devicePixelRatio: window.devicePixelRatio || 1,
        transform: transform
          ? { a: transform.a, b: transform.b, c: transform.c, d: transform.d, e: transform.e, f: transform.f }
          : null,
      };
    });

    if (!canvasInfo || !canvasInfo.transform) return [];

    const graphData = await this.page.evaluate(
      (key) => (window as any)[key]?.(),
      "graph"
    );

    const nodes = graphData?.nodes || graphData?.elements?.nodes;
    if (!nodes || !Array.isArray(nodes)) return [];

    const { a: scaleX, e: translateX, d: scaleY, f: translateY } = canvasInfo.transform;

    return nodes.map((node: any) => {
      const transformedX = node.x * scaleX + translateX;
      const transformedY = node.y * scaleY + translateY;
      const screenX = canvasInfo.left + transformedX;
      const screenY = canvasInfo.top + transformedY;

      const isVisible =
        screenX >= canvasInfo.left &&
        screenX <= canvasInfo.left + canvasInfo.clientWidth &&
        screenY >= canvasInfo.top &&
        screenY <= canvasInfo.top + canvasInfo.clientHeight;

      return {
        id: node.id, screenX, screenY, isVisible,
        canvasWidth: canvasInfo.clientWidth, canvasHeight: canvasInfo.clientHeight,
        x: node.x, y: node.y, transformedX, transformedY,
        transform: { scaleX, translateX, scaleY, translateY },
        canvasInfo: { left: canvasInfo.left, top: canvasInfo.top, clientWidth: canvasInfo.clientWidth, clientHeight: canvasInfo.clientHeight, devicePixelRatio: canvasInfo.devicePixelRatio },
        ...node,
      };
    });
  }

  /** Where node `id` is once the pointer hits the renderer's inner canvas there and resolves to that node's
   *  tooltip. The projected position can settle before the hit-test canvas catches up, so a click made from a
   *  position snapshot alone can miss the node. */
  protected async hittableNodePosition(id: number, action: string): Promise<{ screenX: number; screenY: number }> {
    const caption = await this.page.evaluate((nodeId) => {
      const canvas = document.querySelector("falkordb-canvas");
      const node = canvas?.getGraphData().nodes.find((entry) => entry.id === nodeId);
      const label = (() => {
        if (!canvas) return undefined;
        try {
          return canvas.twoD.getGraph().nodeLabel();
        } catch (error) {
          if (!(error instanceof Error) || !error.message.startsWith("[FalkorDBCanvas] 2D renderer is not active")) throw error;
          return canvas.threeD.getGraph().nodeLabel();
        }
      })();
      if (!node || typeof label !== "function") {
        throw new Error(`Cannot read the canvas tooltip for node ${nodeId}`);
      }
      return String(label(node));
    }, id);

    const seen: { position?: { screenX: number; screenY: number } } = {};
    await expect.poll(async () => {
      const current = (await this.snapshotNodesScreenPositions())
        .find((node) => node.id === id && node.isVisible);
      seen.position = current;
      if (!current) return null;
      const receivesPointer = await this.canvasElement.evaluate((canvas, { screenX, screenY }) => {
        const root = canvas.getRootNode();
        if (!(root instanceof ShadowRoot)) {
          throw new Error("Expected the 2D graph canvas to be inside a shadow root");
        }
        return document.elementFromPoint(screenX, screenY) === root.host
          && root.elementFromPoint(screenX, screenY) === canvas;
      }, current);
      if (!receivesPointer) return null;

      await this.page.mouse.move(current.screenX, current.screenY);
      return (await this.nodeCanvasToolTip.filter({ visible: true }).allTextContents())[0] ?? "";
    }, { message: `the pointer must hit the inner canvas and resolve to node ${id} before ${action}` }).toBe(caption);

    if (!seen.position) throw new Error(`Node ${id} is no longer visible`);
    return seen.position;
  }

  /**
   * Moves the pointer to a canvas position. For a position on a node, waits until the canvas finds
   * the closest one there, and returns where that node is now.
   */
  protected async pointAt(x: number, y: number): Promise<{ x: number; y: number }> {
    const [closest] = (await this.snapshotNodesScreenPositions())
      .map(({ id, screenX, screenY }) => ({ id, distance: Math.hypot(screenX - x, screenY - y) }))
      .filter(({ distance }) => distance < 10)
      .sort((first, second) => first.distance - second.distance);
    if (!closest) {
      await this.page.mouse.move(x, y);
      return { x, y };
    }
    const { screenX, screenY } = await this.hittableNodePosition(closest.id, "the pointer acts on it");
    return { x: screenX, y: screenY };
  }

  /** Selects a canvas element. The app defers selection until the
   *  double-click window has passed, so this waits it out. `additive` holds
   *  Shift, which is what ForceGraph reads to extend a selection instead of
   *  replacing it; `mouse.click` takes no modifiers, so the key is held. */
  async elementClick(x: number, y: number, additive = false): Promise<void> {
    const point = await this.pointAt(x, y);
    if (additive) await this.page.keyboard.down("Shift");
    try {
      await this.page.mouse.click(point.x, point.y);
    } finally {
      if (additive) await this.page.keyboard.up("Shift");
    }
    await this.page.waitForTimeout(400);
  }

  /** Expands/collapses a node. The second click lands inside the double-click
   *  window, so the pending selection is cancelled and only the expand runs. */
  async elementDoubleClick(x: number, y: number): Promise<void> {
    const point = await this.pointAt(x, y);
    await this.page.mouse.dblclick(point.x, point.y);
    await this.page.waitForTimeout(400);
  }

  async waitForCanvasNodeCount(count: number): Promise<void> {
    await this.page.waitForFunction((expected) => {
      const data = (window as unknown as { graph?: () => { nodes?: unknown[] } }).graph?.();
      return data?.nodes?.length === expected;
    }, count);
  }

  /** Shows only the `Hub` node called `name`, expands it and returns the answer to its expansion. */
  async queryAndExpandHub(graphName: string, name: string): Promise<Response> {
    await this.insertQuery(`MATCH (hub:Hub {name:'${name}'}) RETURN hub LIMIT 1`);
    await this.clickRunQuery(false);
    // By name: the canvas may still show the single node of the previous query.
    await this.page.waitForFunction((hub) => {
      const nodes = (window as unknown as { graph?: () => { nodes?: { data?: { name?: string } }[] } }).graph?.().nodes;
      return nodes?.length === 1 && nodes[0].data?.name === hub;
    }, name);
    await this.clickCenterControl();
    const [node] = await this.readNodesScreenPositions();
    const matchesExpansion = isNodeExpansionUrl(graphName);
    const expansion = this.page.waitForResponse((response) =>
      response.request().method() === "GET" && matchesExpansion(new URL(response.url())));
    await this.elementDoubleClick(node.screenX, node.screenY);
    return expansion;
  }

  /** Makes the canvas refuse 2D from the moment an expansion is answered, so its result cannot be drawn. */
  async failSwitchTo2DDuringExpansion(isExpansion: (url: URL) => boolean): Promise<void> {
    await this.page.route(isExpansion, async (route) => {
      const response = await route.fetch();
      await this.page.evaluate(() => {
        const canvas = document.querySelector("falkordb-canvas");
        if (!canvas) throw new Error("The canvas is not mounted");
        canvas.setDimension = async () => { throw new Error("2D is unavailable"); };
      });
      await route.fulfill({ response });
    });
  }

  /** The warnings that an expansion did not, or may not, show every neighbor. */
  public get expansionWarning(): Locator {
    return this.toast.filter({ hasText: /Expansion (?:limited|may be incomplete)/ });
  }

  async closeExpansionWarning(): Promise<void> {
    await this.expansionWarning.locator("[toast-close]").click();
  }

  async getNodesCount(): Promise<string | null> {
    return (await pollForElementContent(this.nodesCount, "Nodes Count", this.nodesCountLoader))?.replace(/[()]/g, '') || null;
  }

  async getEdgesCount(): Promise<string | null> {
    return (await pollForElementContent(this.edgesCount, "Edges Count", this.edgesCountLoader))?.replace(/[()]/g, '') || null;
  }

  async isVisibleErrorToast(): Promise<boolean> {
    return waitForElementToBeVisible(this.errorToast);
  }

  async getNotificationErrorToast(): Promise<boolean> {
    const isVisible = await this.isVisibleErrorToast();
    return isVisible;
  }

  async getErrorToastText(): Promise<string> {
    const isVisible = await this.isVisibleErrorToast();
    if (!isVisible) return "";
    return (await this.errorToast.textContent()) || "";
  }

  async getErrorToastTitle(): Promise<string> {
    const isVisible = await this.isVisibleErrorToast();
    if (!isVisible) return "";
    const title = this.errorToast.getByTestId("toast-title");
    return (await title.textContent()) || "";
  }

  async clickErrorToastCopy(): Promise<void> {
    await interactWhenVisible(
      this.errorToast.getByTestId("toast-copy-raw"),
      (el) => el.click(),
      "Error toast Copy"
    );
  }

  async clickErrorToastSeeMore(): Promise<void> {
    await interactWhenVisible(
      this.errorToast.getByTestId("toast-see-more"),
      (el) => el.click(),
      "Error toast See more"
    );
  }

  async clickErrorToastGoToSettings(): Promise<void> {
    await interactWhenVisible(
      this.errorToastGoToSettingsButton,
      (el) => el.click(),
      "Error toast Go to Settings"
    );
    await waitForURL(this.page, urls.settingsUrl);
  }

  /** Rendered height of the toast against the viewport, and whether its body overflows. */
  async getErrorToastSizing(): Promise<{
    toastHeight: number;
    toastBottom: number;
    viewportHeight: number;
    contentScrollHeight: number;
    contentClientHeight: number;
  }> {
    return this.errorToast.evaluate((toast) => {
      const content = toast.querySelector('[data-testid="toast-content"]');
      const rect = toast.getBoundingClientRect();
      return {
        toastHeight: rect.height,
        toastBottom: rect.bottom,
        viewportHeight: window.innerHeight,
        contentScrollHeight: content?.scrollHeight ?? 0,
        contentClientHeight: content?.clientHeight ?? 0,
      };
    });
  }

  // Monaco renders a diagnostic marker as a `.squiggly-error` decoration in the editor.
  async hasEditorErrorMarker(): Promise<boolean> {
    return waitForElementToBeVisible(this.page.locator(".squiggly-error:visible").first());
  }

  // Waits for the marker to clear: Monaco repaints a replaced query's squiggle a frame later.
  async expectNoEditorErrorMarker(): Promise<void> {
    await expect(this.page.locator(".squiggly-error:visible")).toHaveCount(0);
  }

  async fixWithAiButtonCount(): Promise<number> {
    return this.page.getByTestId("fix-with-ai").count();
  }

  async getLatestErrorToastText(): Promise<string> {
    const toasts = this.page.getByTestId("toast-destructive");
    const count = await toasts.count();
    if (count === 0) return "";
    return (await toasts.nth(count - 1).textContent()) || "";
  }

  async isOfflineIndicatorVisible(): Promise<boolean> {
    const indicator = this.page.locator('[role="status"][aria-label*="offline"]');
    return waitForElementToBeVisible(indicator);
  }

  async getLinksScreenPositions(): Promise<any[]> {
    await this.waitForCanvasAnimationToEnd();
    await this.page.waitForTimeout(500);

    await this.page.waitForFunction(
      (key) => {
        const data = (window as any)[key]?.();
        return (data && ((Array.isArray(data.links) && data.links.length > 0) ||
          (data.elements && Array.isArray(data.elements.links) && data.elements.links.length > 0)));
      },
      "graph",
      { timeout: 20000 }
    );

    const canvasInfo = await this.canvasElement.evaluate((canvasElement: HTMLCanvasElement) => {
      if (!canvasElement) return null;
      const rect = canvasElement.getBoundingClientRect();
      const ctx = canvasElement.getContext("2d");
      const transform = ctx?.getTransform();
      return {
        width: canvasElement.width, height: canvasElement.height,
        clientWidth: rect.width, clientHeight: rect.height,
        left: rect.left, top: rect.top,
        devicePixelRatio: window.devicePixelRatio || 1,
        transform: transform
          ? { a: transform.a, b: transform.b, c: transform.c, d: transform.d, e: transform.e, f: transform.f }
          : null,
      };
    });

    if (!canvasInfo || !canvasInfo.transform) return [];

    const graphData = await this.page.evaluate(
      (key) => (window as any)[key]?.(),
      "graph"
    );

    const links = graphData?.links || graphData?.elements?.links;
    const nodesData = graphData?.nodes || graphData?.elements?.nodes;
    if (!links || !Array.isArray(links) || !nodesData || !Array.isArray(nodesData)) return [];

    const { a: scaleX, e: translateX, d: scaleY, f: translateY } = canvasInfo.transform;

    return links.map((link: any) => {
      const sourceId = typeof link.source === "object" ? link.source.id : link.source;
      const targetId = typeof link.target === "object" ? link.target.id : link.target;
      const source = nodesData.find((n: any) => n.id === sourceId);
      const target = nodesData.find((n: any) => n.id === targetId);

      if (!source || !target) {
        return {
          id: link.id, sourceId, targetId,
          sourceScreenX: 0, sourceScreenY: 0, targetScreenX: 0, targetScreenY: 0,
          midX: 0, midY: 0, isVisible: false,
          canvasWidth: canvasInfo.clientWidth, canvasHeight: canvasInfo.clientHeight,
          ...link,
        };
      }

      const sourceTransformedX = source.x * scaleX + translateX;
      const sourceTransformedY = source.y * scaleY + translateY;
      const targetTransformedX = target.x * scaleX + translateX;
      const targetTransformedY = target.y * scaleY + translateY;
      const sourceScreenX = canvasInfo.left + sourceTransformedX;
      const sourceScreenY = canvasInfo.top + sourceTransformedY;
      const targetScreenX = canvasInfo.left + targetTransformedX;
      const targetScreenY = canvasInfo.top + targetTransformedY;
      const midX = (sourceScreenX + targetScreenX) / 2;
      const midY = (sourceScreenY + targetScreenY) / 2;

      const isVisible =
        ((sourceScreenX >= canvasInfo.left && sourceScreenX <= canvasInfo.left + canvasInfo.clientWidth) ||
          (targetScreenX >= canvasInfo.left && targetScreenX <= canvasInfo.left + canvasInfo.clientWidth) ||
          (midX >= canvasInfo.left && midX <= canvasInfo.left + canvasInfo.clientWidth)) &&
        ((sourceScreenY >= canvasInfo.top && sourceScreenY <= canvasInfo.top + canvasInfo.clientHeight) ||
          (targetScreenY >= canvasInfo.top && targetScreenY <= canvasInfo.top + canvasInfo.clientHeight) ||
          (midY >= canvasInfo.top && midY <= canvasInfo.top + canvasInfo.clientHeight));

      return {
        id: link.id, sourceId, targetId, sourceScreenX, sourceScreenY, targetScreenX, targetScreenY,
        midX, midY, isVisible, canvasWidth: canvasInfo.clientWidth, canvasHeight: canvasInfo.clientHeight,
        sourceX: source.x, sourceY: source.y, targetX: target.x, targetY: target.y,
        sourceTransformedX, sourceTransformedY, targetTransformedX, targetTransformedY,
        transform: { scaleX, translateX, scaleY, translateY },
        canvasInfo: { left: canvasInfo.left, top: canvasInfo.top, clientWidth: canvasInfo.clientWidth, clientHeight: canvasInfo.clientHeight, devicePixelRatio: canvasInfo.devicePixelRatio },
        ...link,
      };
    });
  }

  // TABS
  public get graphTab(): Locator {
    return this.page.getByTestId("graphTab");
  }

  public get tableTab(): Locator {
    return this.page.getByTestId("tableTab");
  }

  public get schemaTab(): Locator {
    return this.page.getByTestId("schemaTab");
  }

  private get metadataTab(): Locator {
    return this.page.getByTestId("metadataTab");
  }

  private get graphsTabInHeader(): Locator {
    return this.page.getByTestId("GraphsButton");
  }

  // EDITOR
  public get editorContainer(): Locator {
    return this.page.getByTestId(`editorContainer`);
  }

  public get clearEditor(): Locator {
    return this.page.getByTestId(`clearEditor`);
  }

  public get editorRun(): Locator {
    return this.page.getByTestId(`editorRun`);
  }

  public get editorMaximize(): Locator {
    return this.page.getByTestId(`editorMaximize`);
  }

  public get editorMinimize(): Locator {
    return this.page.getByTestId("editorMinimize");
  }

  // QUERY HISTORY
  public get queryHistory(): Locator {
    return this.page.getByTestId(`queryHistory`);
  }

  public get queryHistorySearch(): Locator {
    return this.page.getByTestId(`queryHistorySearch`);
  }

  public get queryHistoryButtonByIndex(): Locator {
    return this.page.getByTestId(`queryHistoryButtonByIndex`);
  }

  public get queryHistoryEditorInput(): Locator {
    return this.page.getByTestId(`queryHistoryEditorInput`);
  }

  public get queryHistoryEditorRun(): Locator {
    return this.page.getByTestId(`queryHistoryEditorRun`);
  }

  private get querySearchList(): Locator {
    return this.page.locator(".suggest-widget.visible").first();
  }

  private get querySearchListItems(): Locator {
    return this.querySearchList.locator(
      ".monaco-list-row .contents, .monaco-list-row .label-name"
    );
  }

  public querySuggestion(name: string): Locator {
    return this.querySearchList.locator(".monaco-list-row")
      .filter({ has: this.page.locator(".label-name").getByText(name, { exact: true }) });
  }

  async openQuerySuggestions(): Promise<void> {
    await this.page.keyboard.press("End");
    await this.page.keyboard.press("Control+Space");
  }

  async procedureTokenType(): Promise<string> {
    return this.page.evaluate(() => {
      const m = (window as unknown as { monaco?: typeof import("monaco-editor") }).monaco;
      if (!m) throw new Error("Monaco is not available");
      return m.editor.tokenize("SPpaths", "cypher-custom-language")[0]?.[0]?.type ?? "";
    });
  }

  async waitForProcedureCatalog(): Promise<void> {
    await expect.poll(() => this.procedureTokenType()).toMatch(/^function\./);
  }

  async acceptQuerySuggestion(name: string): Promise<void> {
    const target = this.querySuggestion(name);
    await expect(target).toBeVisible();
    const focused = this.querySearchList.locator(".monaco-list-row.focused");
    const targetIndexText = await target.getAttribute("data-index");
    const focusedIndexText = await focused.getAttribute("data-index");
    if (targetIndexText === null || focusedIndexText === null) {
      throw new Error("Monaco suggestion row is missing its index");
    }
    const targetIndex = Number(targetIndexText);
    const focusedIndex = Number(focusedIndexText);
    if (!Number.isInteger(targetIndex) || !Number.isInteger(focusedIndex)) {
      throw new Error("Monaco suggestion row has an invalid index");
    }
    const direction = targetIndex >= focusedIndex ? "ArrowDown" : "ArrowUp";
    for (let i = 0; i < Math.abs(targetIndex - focusedIndex); i += 1) {
      await this.page.keyboard.press(direction);
    }
    await expect(target).toHaveClass(/focused/);
    await this.page.keyboard.press("Enter");
  }

  async queryText(): Promise<string> {
    return this.page.evaluate(() => {
      const m = (window as unknown as { monaco?: typeof import("monaco-editor") }).monaco;
      const container = document.querySelector('[data-testid="editorContainer"]');
      const editor = m?.editor.getEditors().find((e) => container?.contains(e.getContainerDomNode()));
      if (!editor) throw new Error("Monaco editor not found");
      return editor.getValue();
    });
  }

  private get duplicateGraphBtn(): Locator {
    return this.page.getByTestId("duplicateGraph");
  }

  /**
   * Ensures the graph info side panel is expanded.
   * react-resizable-panels v4 renders content inside collapsed panels
   * (overflow: visible on outer div), so Playwright's isVisible() returns
   * true even when the panel is at 0% width. We check the panel's actual
   * bounding box width instead.
   */
  private async ensureGraphInfoPanelOpen(): Promise<void> {
    // Bounded: boundingBox() waits forever on a selector that matches nothing,
    // which turns a typo into an opaque test timeout instead of a fallback.
    const panelWidth = async () =>
      (await this.graphInfoPanel.boundingBox({ timeout: 1000 }).catch(() => null))?.width ?? 0;
    // /graph auto-expands the panel after mount. If that lands between reading
    // a collapsed width and clicking the toggle, the click collapses it again,
    // so re-read and retry instead of trusting one measurement.
    await expect(async () => {
      if ((await panelWidth()) > 50) return;
      await this.graphInfoToggle.click({ timeout: 2000 });
      // `visible` is meaningless here (see above) — poll the same width instead.
      await expect.poll(panelWidth, { timeout: 2000 }).toBeGreaterThan(50);
    }).toPass({ timeout: 15000 });
  }

  private get duplicateGraphInput(): Locator {
    return this.page.getByTestId("duplicateGraphInput");
  }

  private get searchInputGraphs(): Locator {
    return this.page.getByTestId("searchInputGraphs");
  }

  private get duplicateGraphConfirm(): Locator {
    return this.page.getByTestId("duplicateGraphConfirm");
  }

  private get graphInfoToggle(): Locator {
    return this.page.getByTestId("graphInfoToggle");
  }

  /**
   * The panel body from graphInfo.tsx. It is the only element carrying this
   * test id — react-resizable-panels overwrites any `data-testid` passed to
   * `ResizablePanel` with the panel's own id, so the wrapper cannot be tagged.
   * Being `w-full` inside the panel, its box still reports the real width.
   */
  private get graphInfoPanel(): Locator {
    return this.page.getByTestId("graphInfoPanel");
  }

  private get closeHelpMessage(): Locator {
    return this.page.locator("iframe[title='Close message']");
  }

  async getBoundingBoxCanvasElement(): Promise<null | {
    x: number;
    y: number;
    width: number;
    height: number;
  }> {
    const boundingBox = await interactWhenVisible(
      this.canvasElement,
      (el) => el.boundingBox(),
      "Canvas Element"
    );
    return boundingBox;
  }

  async getAttributeCanvasElement(attribute: string): Promise<string> {
    const attributeValue = await interactWhenVisible(
      this.canvasElement,
      (el) => el.getAttribute(attribute),
      "Canvas Element"
    );
    return attributeValue ?? "";
  }

  async fillCreateGraphInput(text: string): Promise<void> {
    await interactWhenVisible(
      this.insertInput,
      (el) => el.fill(text),
      "Create Graph Input"
    );
  }

  async fillSearch(text: string): Promise<void> {
    await interactWhenVisible(
      this.search(),
      (el) => el.fill(text),
      "Search Graph"
    );
  }

  async fillInput(text: string): Promise<void> {
    await interactWhenVisible(
      this.input,
      (el) => el.fill(text),
      `Input Graphs`
    );
  }

  async fillQueryHistorySearch(text: string): Promise<void> {
    await interactWhenVisible(
      this.queryHistorySearch,
      (el) => el.fill(text),
      "Query History Search"
    );
  }

  async fillElementCanvasSearch(
    text: string
  ): Promise<void> {
    await interactWhenVisible(
      this.elementCanvasSearch,
      (el) => el.fill(text),
      `Element Canvas Search Graph`
    );
  }

  async pressElementCanvasSearchKey(key: string): Promise<void> {
    await interactWhenVisible(
      this.elementCanvasSearch,
      (el) => el.press(key),
      `Element Canvas Search Graph key ${key}`
    );
  }

  async clickCanvasElement(x: number, y: number): Promise<void> {
    // getNodesScreenPositions/getLinksScreenPositions return absolute page
    // coordinates (they add the canvas rect's left/top). Playwright's
    // click({ position }) is relative to the element's top-left, so convert
    // absolute -> element-relative using the canvas rect.
    const offset = await this.canvasElement.evaluate((el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      return { left: rect.left, top: rect.top };
    });
    await interactWhenVisible(
      this.canvasElement,
      (el) => el.click({ position: { x: x - offset.left, y: y - offset.top } }),
      "Canvas Element"
    );
  }

  async clickEditorInput(): Promise<void> {
    // Dismiss any open Radix tooltips that may overlay the editor
    await this.page.keyboard.press("Escape");
    await interactWhenVisible(
      this.editorContainer,
      (el) => el.click(),
      "Editor Input",
      1000,
      15
    );
  }

  async clickClearEditorInput(): Promise<void> {
    await interactWhenVisible(
      this.clearEditor,
      (el) => el.click(),
      "Clear Editor Input"
    );
  }

  async getEditorInput(): Promise<string | null> {
    return interactWhenVisible(
      this.editorContainer,
      (el) => el.getAttribute("data-value"),
      "Editor Input"
    );
  }

  async clickCreateGraph(): Promise<void> {
    await this.ensureGraphInfoPanelOpen();
    await interactWhenVisible(
      this.create,
      (el) => el.click(),
      "Create Graph"
    );
  }

  async clickConfirmCreateGraph(): Promise<void> {
    await interactWhenVisible(
      this.createConfirm,
      (el) => el.click(),
      "Create Graph Confirm"
    );
  }

  async clickCreateCancel(): Promise<void> {
    await interactWhenVisible(
      this.createCancel,
      (el) => el.click(),
      "Create Graph Cancel"
    );
  }

  async clickCloseHelpMessage(): Promise<void> {
    await interactWhenVisible(
      this.closeHelpMessage,
      (el) => el.click(),
      "Close Help Message"
    );
  }

  async isVisibleCloseHelpMessage(): Promise<boolean> {
    return waitForElementToBeVisible(this.closeHelpMessage);
  }

  async clickDelete(): Promise<void> {
    await interactWhenVisible(
      this.deleteBtn,
      (el) => el.click(),
      "Delete Graph"
    );
  }

  async clickDeleteConfirm(): Promise<void> {
    await interactWhenVisible(
      this.deleteConfirm,
      (el) => el.click(),
      "Confirm Delete Graph"
    );
  }

  async clickDeleteCancel(): Promise<void> {
    await interactWhenVisible(
      this.deleteCancel,
      (el) => el.click(),
      "Cancel Delete Graph"
    );
  }

  async clickExport(): Promise<void> {
    await interactWhenVisible(
      this.exportBtn,
      (el) => el.click(),
      "Export Graph"
    );
  }

  async clickExportConfirm(): Promise<void> {
    await interactWhenVisible(
      this.exportConfirm,
      (el) => el.click(),
      "Confirm Export Graph"
    );
  }

  async clickExportCancel(): Promise<void> {
    await interactWhenVisible(
      this.exportCancel,
      (el) => el.click(),
      "Cancel Export Graph"
    );
  }

  async clickSelect(type: Type = "Graph"): Promise<void> {
    if (type === "Graph") {
      await this.ensureGraphInfoPanelOpen();
    }
    await interactWhenVisible(
      this.select(type),
      (el) => el.click(),
      `Select ${type}`
    );
  }

  async clickSelectItem(id: string, type: Type = "Graph"): Promise<void> {
    await interactWhenVisible(
      this.selectItem(type, id),
      (el) => el.click(),
      `Select ${type} Item ${id}`
    );
  }

  async clickSearch(): Promise<void> {
    await interactWhenVisible(
      this.search(),
      (el) => el.click(),
      "Search Graph"
    );
  }

  async clickElementCanvasAdd(): Promise<void> {
    await interactWhenVisible(
      this.elementCanvasAdd,
      (el) => el.click(),
      "Add Element"
    );
  }

  async clickElementCanvasAddNode(): Promise<void> {
    await interactWhenVisible(
      this.elementCanvasAddNode,
      (el) => el.click(),
      "Add Node"
    );
  }

  async clickElementCanvasAddEdge(): Promise<void> {
    await interactWhenVisible(
      this.elementCanvasAddEdge,
      (el) => el.click(),
      "Add Edge"
    );
  }

  async clickDeleteElement(): Promise<void> {
    await interactWhenVisible(
      this.deleteElement(),
      (el) => el.click(),
      "Delete Element"
    );
  }

  async clickDeleteElementConfirm(): Promise<void> {
    await interactWhenVisible(
      this.deleteElementConfirm,
      (el) => el.click(),
      "Confirm Delete Element"
    );
  }

  async clickDeleteElementCancel(): Promise<void> {
    await interactWhenVisible(
      this.deleteElementCancel,
      (el) => el.click(),
      "Cancel Delete Element"
    );
  }

  async clickAnimationControl(): Promise<void> {
    await interactWhenVisible(
      this.animationControl,
      (el) => el.click(),
      "Animation Control"
    );
  }

  async clickDimControl(): Promise<void> {
    await interactWhenVisible(
      this.dimControl,
      (el) => el.click(),
      "Dim Control"
    );
  }

  async clickDimensionControl(dimension: "2d" | "3d"): Promise<void> {
    await interactWhenVisible(
      this.dimensionControl(dimension),
      (el) => el.click(),
      `Dimension Control ${dimension}`
    );
  }

  async selectLayout(layout: "Force" | "Tree"): Promise<void> {
    const layoutControl = this.page.getByTestId("layoutControl");
    await layoutControl.click();
    if (layout === "Tree") {
      await this.page.getByTestId("layoutTreeSub").click();
      await this.page.getByTestId("layoutTreeDirection-td").click();
    } else {
      await this.page.getByRole("menuitemradio", { name: "Force", exact: true }).click();
    }
    await expect(layoutControl).toHaveText(layout);
  }

  async selectTreeDirection(direction: "td" | "bu" | "lr" | "rl"): Promise<void> {
    const layoutControl = this.page.getByTestId("layoutControl");
    await layoutControl.click();
    await this.page.getByTestId("layoutTreeSub").click();
    await this.page.getByTestId(`layoutTreeDirection-${direction}`).click();
    await expect(layoutControl).toHaveText("Tree");
  }

  async isDimensionSelected(dimension: "2d" | "3d"): Promise<boolean> {
    await waitForElementToBeVisible(this.dimensionControl(dimension));
    return (await this.dimensionControl(dimension).getAttribute("aria-checked")) === "true";
  }

  /**
   * The dimension the canvas is actually drawing in. The 3D renderer loads on
   * first use, so this lags the control until the switch has finished.
   */
  async getCanvasDimension(): Promise<"2d" | "3d" | null> {
    return this.page.evaluate(() => {
      const canvas = document.querySelector("falkordb-canvas");
      if (!canvas) return null;
      const dimension = canvas.getDimension();
      try {
        if (dimension === "2d") canvas.twoD.getGraph();
        else canvas.threeD.getGraph();
        return dimension;
      } catch (error) {
        const renderer = dimension === "2d" ? "2D" : "3D";
        if (error instanceof Error && error.message.startsWith(`[FalkorDBCanvas] ${renderer} renderer is not active`)) return null;
        throw error;
      }
    });
  }

  private get graphCanvas(): Locator {
    return this.graphCanvasWrapper.locator("falkordb-canvas");
  }

  async getCanvasNodesCount(): Promise<number> {
    return this.graphCanvas.evaluate((element) => (element as FalkorDBCanvas).getGraphData().nodes.length);
  }

  async getCanvasViewport(): Promise<TwoDViewportState> {
    return this.graphCanvas.evaluate((element) => (element as FalkorDBCanvas).twoD.getViewport());
  }

  async setCanvasViewport(viewport: TwoDViewportState): Promise<void> {
    await this.graphCanvas.evaluate((element, target) => (element as FalkorDBCanvas).twoD.setViewport(target), viewport);
  }

  /** Records the rounded `centerX` of every viewport the app applies from now on; returns a reader for them. */
  async recordCanvasViewports(): Promise<() => Promise<number[]>> {
    const applied = await this.graphCanvas.evaluateHandle((element) => {
      const canvas = element as FalkorDBCanvas;
      const setViewport = canvas.twoD.setViewport.bind(canvas.twoD);
      const centers: number[] = [];
      canvas.twoD.setViewport = (viewport) => {
        if (viewport) centers.push(Math.round(viewport.centerX));
        setViewport(viewport);
      };
      return centers;
    });
    return () => applied.jsonValue();
  }

  /**
   * Click the `index`th node while the canvas is in 3D, at its projected
   * screen position. Returns the node's id.
   */
  async clickNodeIn3D(index = 0, clickCount: 1 | 2 = 1): Promise<number> {
    let target = { id: -1, x: 0, y: 0, label: "" };
    // The library resolves what is under the pointer on a throttled frame, and a
    // click lands on whatever that last resolved, so the click waits for the
    // hover tooltip to name the target node; any other node's tooltip, current
    // or stale, means the click would land elsewhere. Until the 3D layout has
    // landed, the camera may still move to fit it, so the node's position is
    // read again until the hover holds.
    await expect(async () => {
      target = await this.page.evaluate((i) => {
        const canvas = document.querySelector("falkordb-canvas")!;
        const node = canvas.getGraphData().nodes[i] as ReturnType<typeof canvas.getGraphData>["nodes"][number] & { z: number };
        // The 3D renderer is internal to the canvas; only its screen projection
        // and the tooltip label it gives this node are needed here.
        const { graph3d } = canvas as unknown as {
          graph3d: {
            graph: {
              graph2ScreenCoords(x: number, y: number, z: number): { x: number; y: number };
              nodeLabel(): (n: typeof node) => string;
            };
          };
        };
        const screen = graph3d.graph.graph2ScreenCoords(node.x!, node.y!, node.z);
        const rect = canvas.getBoundingClientRect();
        return { id: node.id, x: rect.left + screen.x, y: rect.top + screen.y, label: graph3d.graph.nodeLabel()(node) };
      }, index);
      await this.page.mouse.move(target.x, target.y);
      await expect(this.nodeCanvasToolTip).toHaveText(target.label, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await this.page.mouse.click(target.x, target.y, { clickCount });
    return target.id;
  }

  /** The id the data panel shows for the selected node, or null while none is shown. */
  async getDataPanelNodeId(): Promise<number | null> {
    const id = this.page.getByTestId("DataPanel").locator("p", { hasText: /^ID:/ }).first();
    // Counted first: reading the text would wait out the timeout for a panel that isn't open.
    if (await id.count() === 0) return null;
    const match = (await id.textContent())?.match(/ID:\s*(\d+)/);
    return match ? Number(match[1]) : null;
  }

  async isDimControlChecked(): Promise<boolean> {
    await waitForElementToBeVisible(this.dimControl);
    const state = await this.dimControl.getAttribute("data-state");
    return state === "checked";
  }

  async isDimContainerVisible(): Promise<boolean> {
    return waitForElementToBeVisible(this.dimContainer);
  }

  async getSelectionCount(): Promise<number> {
    await waitForElementToBeVisible(this.graphCanvasWrapper);
    const count = await this.graphCanvasWrapper.getAttribute("data-selection-count");
    return count ? parseInt(count, 10) : 0;
  }

  async isFocusActive(): Promise<boolean> {
    await waitForElementToBeVisible(this.graphCanvasWrapper);
    const active = await this.graphCanvasWrapper.getAttribute("data-focus-active");
    return active === "true";
  }

  async clickZoomInControl(): Promise<void> {
    await interactWhenVisible(
      this.zoomInControl,
      (el) => el.click(),
      "Zoom In Control"
    );
  }

  async clickZoomOutControl(): Promise<void> {
    await interactWhenVisible(
      this.zoomOutControl,
      (el) => el.click(),
      "Zoom Out Control"
    );
  }

  async offsetViewportFromNode(id: number, x: number, y: number): Promise<void> {
    await this.graphCanvasWrapper.locator("falkordb-canvas").evaluate((element, offset) => {
      const canvas = element as FalkorDBCanvas;
      const node = canvas.getGraphData().nodes.find(item => item.id === offset.id);
      const viewport = canvas.twoD.getViewport();
      if (!node || node.x === undefined || node.y === undefined || !viewport) {
        throw new Error("Cannot position viewport without a rendered node");
      }
      canvas.twoD.setViewport({ zoom: viewport.zoom, centerX: node.x + offset.x, centerY: node.y + offset.y });
    }, { id, x, y });
  }

  async getNodeViewport(id: number): Promise<{
    centerX: number; centerY: number; zoom: number; nodeX: number; nodeY: number;
  } | null> {
    return this.graphCanvasWrapper.locator("falkordb-canvas").evaluate((element, nodeId) => {
      const canvas = element as FalkorDBCanvas;
      const node = canvas.getGraphData().nodes.find(item => item.id === nodeId);
      const viewport = canvas.twoD.getViewport();
      if (!node || node.x === undefined || node.y === undefined || !viewport) return null;
      return { ...viewport, nodeX: node.x, nodeY: node.y };
    }, id);
  }

  async clickCenterControl(): Promise<void> {
    await interactWhenVisible(
      this.centerControl,
      (el) => el.click(),
      "Center Control"
    );
  }

  async clickGraphTab(): Promise<void> {
    await interactWhenVisible(this.graphTab, (el) => el.click(), "Graph Tab");
  }

  async clickSchemaTab(): Promise<void> {
    await interactWhenVisible(this.schemaTab, (el) => el.click(), "schema tab");
  }

  // GRAPH TAB STRIP
  // The per-connection working contexts in the sub-header. Every test id is
  // keyed on the tab's stable id, so a rename never moves a selector. Tests
  // still address a tab by its visible label — the container carries it in
  // `data-tab-label` and the controls are looked up inside that container.
  public get tabStrip(): Locator {
    return this.page.getByTestId("graphSubHeader");
  }

  public get addTabButton(): Locator {
    return this.page.getByTestId("graphTabAdd");
  }

  public get firstTabSelect(): Locator {
    return this.page.locator('[data-testid^="graphTabSelect-"]').first();
  }

  public tabSelect(testId: string): Locator {
    return this.page.getByTestId(testId);
  }

  public stripTab(label: string): Locator {
    // Labels are user-supplied: quote them so a `"` or `\` cannot break out of
    // the attribute selector.
    return this.tabStrip.locator(`[data-tab-label=${JSON.stringify(label)}]`);
  }

  /** Positional access, for cases where labels repeat (several blank tabs). */
  public stripTabAt(index: number): Locator {
    return this.tabStrip.locator('[data-tab-label]').nth(index);
  }

  public stripTabClose(label: string): Locator {
    return this.stripTab(label).locator('[data-testid^="graphTabClose-"]');
  }

  async getStripTabLabels(): Promise<string[]> {
    await this.tabStrip.waitFor({ state: "visible" });
    return this.tabStrip.locator('[data-testid^="graphTabSelect-"]').allInnerTexts();
  }

  async getStripTabCount(): Promise<number> {
    await this.tabStrip.waitFor({ state: "visible" });
    return this.tabStrip.locator('[data-testid^="graphTabSelect-"]').count();
  }

  /** The stable ids currently in the strip, in display order. */
  async getStripTabIds(): Promise<string[]> {
    await this.tabStrip.waitFor({ state: "visible" });
    return this.tabStrip.locator("[data-tab-label]").evaluateAll(
      (els) => els.map((el) => el.getAttribute("data-testid")?.replace(/^graphTab-/, "") ?? "")
    );
  }

  async addStripTab(): Promise<void> {
    await interactWhenVisible(this.addTabButton, (el) => el.click(), "Add Tab");
  }

  async selectStripTab(label: string): Promise<void> {
    await interactWhenVisible(
      this.stripTab(label).locator('[data-testid^="graphTabSelect-"]'),
      (el) => el.click(),
      `Select Tab ${label}`
    );
  }

  async closeStripTab(label: string): Promise<void> {
    await interactWhenVisible(
      this.stripTabClose(label),
      (el) => el.click(),
      `Close Tab ${label}`
    );
  }

  /** Renames via the pencil affordance. An empty name clears back to the graph name. */
  async renameStripTab(label: string, name: string): Promise<void> {
    const tab = this.stripTab(label);
    await interactWhenVisible(
      tab.locator('[data-testid^="graphTabRenameTrigger-"]'),
      (el) => el.click(),
      `Rename Trigger ${label}`
    );
    const input = tab.locator('[data-testid^="graphTabRename-"]');
    await input.waitFor({ state: "visible" });
    await input.fill(name);
    await input.press("Enter");
  }

  async getGraphTabEnabled(): Promise<boolean> {
    return waitForElementToBeEnabled(this.graphTab);
  }

  async clickTableTab(): Promise<void> {
    await interactWhenVisible(this.tableTab, (el) => el.click(), "Table Tab");
  }

  async getTableTabEnabled(): Promise<boolean> {
    return waitForElementToBeEnabled(this.tableTab);
  }

  async getMetadataTabEnabled(): Promise<boolean> {
    return waitForElementToBeEnabled(this.metadataTab);
  }

  async clickMetadataTab(): Promise<void> {
    await interactWhenVisible(
      this.metadataTab,
      (el) => el.click(),
      "Metadata Tab"
    );
  }

  async clickElementCanvasSuggestionByName(
    name: string
  ): Promise<void> {
    await interactWhenVisible(
      this.elementCanvasSuggestionByName(name),
      (el) => el.click(),
      `Element Canvas Suggestion Graph ${name}`
    );
  }

  async clickLabelsButtonByLabel(
    label: ElementLabel,
    name: string
  ): Promise<void> {
    await interactWhenVisible(
      this.labelsButtonByName(label, name),
      (el) => el.click(),
      `Labels Panel Button Graph ${label} ${name}`
    );
  }

  async clickEditorRun(): Promise<void> {
    await interactWhenVisible(this.editorRun, (el) => el.click(), "Editor Run");
  }

  async clickManage(): Promise<void> {
    await interactWhenVisible(
      this.manage,
      (el) => el.click(),
      "Manage Graphs Button"
    );
  }

  async clickTableCheckboxByName(name: string): Promise<void> {
    await interactWhenVisible(
      this.tableCheckboxByName(name),
      (el) => el.click(),
      `Table Graphs Checkbox ${name}`
    );
  }

  async clickEditButton(): Promise<void> {
    await interactWhenVisible(
      this.editButton,
      (el) => el.click(),
      `Edit Button Graphs`
    );
  }

  async clickDuplicateGraphBtn(): Promise<void> {
    await interactWhenVisible(
      this.duplicateGraphBtn,
      (el) => el.click(),
      `Duplicate Graph Button`
    );
  }

  async insertDuplicateGraphInput(input: string): Promise<void> {
    await interactWhenVisible(
      this.duplicateGraphInput,
      (el) => el.fill(input),
      `Insert Duplicate Graph Input`
    );
  }

  async clickDuplicateGraphConfirm(): Promise<void> {
    await this.submitDuplicateGraph();
    // Wait until the confirmation dialog disappears
    await waitForElementToNotBeVisible(this.duplicateGraphConfirm);
    // And wait for the success toast to show up
    await this.isVisibleToast();
  }

  async submitDuplicateGraph(): Promise<void> {
    await interactWhenVisible(
      this.duplicateGraphConfirm,
      (el) => el.click(),
      `Confirm Duplicate Graph`
    );
  }

  async searchManagedGraphs(name: string): Promise<void> {
    await this.searchInputGraphs.fill(name);
  }

  private managedGraphRow(name: string): Locator {
    return this.page.getByRole("row").filter({ has: this.tableCheckboxByName(name) });
  }

  graphNameEditor(name: string): Locator {
    return this.managedGraphRow(name).getByTestId("inputGraphs");
  }

  async editManagedGraph(name: string): Promise<void> {
    const row = this.managedGraphRow(name);
    await row.hover();
    await row.getByTestId("editButtonGraphs").click();
  }

  async submitManagedGraphName(name: string): Promise<void> {
    await this.managedGraphRow(name).getByTestId("saveButtonGraphs").click();
  }

  async expectEmptyGraphNameError(): Promise<void> {
    await expect(this.page.getByText("Graph name cannot be empty", { exact: true })).toBeVisible();
  }

  async dismissErrorToast(): Promise<void> {
    await this.errorToast.locator("[toast-close]").click();
    await expect(this.errorToast).toHaveCount(0);
  }

  async expectNoGraphCreatedToast(): Promise<void> {
    await expect(this.page.getByText("Graph created successfully", { exact: true })).toHaveCount(0);
  }

  async expectGraphNameExistsError(): Promise<void> {
    await expect(this.page.getByText("Graph name already exists", { exact: true })).toBeVisible();
  }

  async clickSaveButton(): Promise<void> {
    await interactWhenVisible(
      this.saveButton,
      (el) => el.click(),
      `Save Button Graphs`
    );
  }

  async hoverCanvasElement(x: number, y: number): Promise<void> {
    await interactWhenVisible(
      this.canvasElement,
      (el) => el.hover({ position: { x, y } }),
      "Canvas Element"
    );
  }

  async hoverTableRowByName(name: string): Promise<void> {
    await interactWhenVisible(
      this.tableRowByName(name),
      (el) => el.hover(),
      `Table Graphs Row ${name}`
    );
  }

  async isVisibleSelectItem(name: string): Promise<boolean> {
    return waitForElementToBeVisible(this.selectItem("Graph", name));
  }

  async isEnabledEditorRun(): Promise<boolean> {
    return waitForElementToBeEnabled(this.editorRun);
  }

  async clickGraphsTabInHeader(): Promise<void> {
    await interactWhenVisible(
      this.graphsTabInHeader,
      (el) => el.click(),
      "Graphs Tab in Header"
    );
  }

  async isVisibleLabelsButtonByName(
    label: ElementLabel,
    name: string
  ): Promise<boolean> {
    return waitForElementToBeVisible(this.labelsButtonByName(label, name));
  }

  async getLabelsButtonByNameContent(
    label: ElementLabel,
    name: string
  ): Promise<string | null> {
    const content = await interactWhenVisible(
      this.labelsButtonByName(label, name),
      (el) => el.textContent(),
      `Graph label ${name}`
    );
    return content;
  }

  async isVisibleEditButton(): Promise<boolean> {
    return waitForElementToBeVisible(this.editButton);
  }

  async isVisibleToast(): Promise<boolean> {
    return waitForElementToBeVisible(this.toast);
  }

  async getNodeCanvasToolTipContent(): Promise<string | null> {
    const content = await interactWhenVisible(
      this.nodeCanvasToolTip,
      (el) => el.textContent(),
      "Node Canvas Tooltip"
    );
    return content;
  }

  async searchElementInCanvas(
    name: string
  ): Promise<void> {
    return this.searchTextAndSelectInCanvas(name, name);
  }

  /** Searches the canvas for `text` and picks the suggestion for `name`. */
  async searchTextAndSelectInCanvas(text: string, name: string): Promise<void> {
    await this.fillElementCanvasSearch(text);
    await this.clickElementCanvasSuggestionByName(name);
  }

  async isElementCanvasSuggestionVisible(name: string): Promise<boolean> {
    return waitForElementToBeVisible(this.elementCanvasSuggestionByName(name));
  }

  async isSearchElementInCanvasVisible(name: string): Promise<boolean> {
    await this.fillElementCanvasSearch(name);
    return this.elementCanvasSuggestionList.isVisible();
  }

  async getGraphsCountInList(graphName: string): Promise<number> {
    await this.clickSelect();
    await this.fillSearch(graphName);
    const items = this.page.locator('//ul[@data-testid="queryList"]//li');
    const count = await items.count();
    return count;
  }

  /**
   * Sets the graphs order the way the browser settings page persists it, and
   * reloads so the providers pick it up (the value is read once on load).
   */
  async setGraphsSortOrder(order: string): Promise<void> {
    await this.page.evaluate(
      (value) => localStorage.setItem("graphsSortOrder", value),
      order
    );
    await this.refreshPage();
  }

  private get listedGraphNames(): Locator {
    return this.page.locator(
      '//ul[@data-testid="queryList"]//p[contains(@data-testid, "selectGraph")]'
    );
  }

  /**
   * The graph names as the select list renders them, in display order, narrowed
   * to the graphs matching `searchTerm` so a shared server doesn't affect it.
   */
  async getGraphNamesInList(
    searchTerm: string,
    expectedCount: number
  ): Promise<string[]> {
    await this.clickSelect();
    await this.fillSearch(searchTerm);
    const names = this.listedGraphNames;
    // The search is debounced, so the unfiltered list is still on screen for a
    // moment; wait for it to settle on the matches before reading the order.
    await expect(names).toHaveCount(expectedCount);
    return (await names.allInnerTexts()).map((name) => name.trim());
  }

  /**
   * One read of the graph names the select list shows for `searchTerm`, opening
   * the list when it is closed. It does not wait for the list to settle, so poll
   * it; close the list with `closeGraphList` before leaving the page's graph view.
   */
  async readGraphNamesInList(searchTerm: string): Promise<string[]> {
    if (!(await this.search().isVisible())) await this.clickSelect();
    await this.fillSearch(searchTerm);
    const names = this.listedGraphNames;
    return (await names.allInnerTexts()).map((name) => name.trim());
  }

  async closeGraphList(): Promise<void> {
    await this.page.keyboard.press("Escape");
    await expect(this.search()).toBeHidden();
  }

  async verifyGraphExists(graphName: string, apiCall?: any): Promise<boolean> {
    if (apiCall) {
      let attempts = 0;
      const maxAttempts = 10;
      while (attempts < maxAttempts) {
        const graphs = await apiCall.getGraphs();
        const graphExistsInAPI = graphs.opts.includes(graphName);
        if (!graphExistsInAPI) {
          break;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 1000);
        });
        attempts += 1;
      }
    }

    try {
      await this.clickSelect();
      await this.fillSearch(graphName);
      return await this.isVisibleSelectItem(graphName);
    } catch (error) {
      console.log("Graph selector interaction failed:", error);
      return false;
    }
  }

  async addGraph(graphName: string, waitForVisibility = true): Promise<void> {
    await this.clickCreateGraph();
    await this.fillCreateGraphInput(graphName);
    await expect(this.insertInput).toHaveValue(graphName);
    await this.clickConfirmCreateGraph();
    if (waitForVisibility) {
      await waitForElementToNotBeVisible(this.createConfirm);
      // Wait for the editor to become visible after graph creation
      await waitForElementToBeVisible(this.editorContainer, 1000, 10);
    }
    // Wait for the editor to stabilize after graph creation triggers re-renders
    await waitForElementToBeVisible(this.editorContainer, 500, 20);
  }

  async removeGraph(graphName: string): Promise<void> {
    await this.clickSelect();
    await this.clickManage();
    await this.clickTableCheckboxByName(graphName);
    await this.clickDelete();
    await this.clickDeleteConfirm();
    await waitForElementToNotBeVisible(this.deleteConfirm);
  }

  async insertQuery(query: string, { focus = true }: { focus?: boolean } = {}): Promise<void> {
    if (focus) await this.clickEditorInput();
    // Set editor content through Monaco to avoid flaky keyboard-based replacement
    // when previous content exists or keybindings intercept keystrokes.
    await expect.poll(() => this.page.evaluate(() => {
      const m = (window as unknown as { monaco?: typeof import("monaco-editor") }).monaco;
      const container = document.querySelector('[data-testid="editorContainer"]');
      return !!m
        && !!container
        && m.editor.getEditors().some((e) => container.contains(e.getContainerDomNode()));
    }), { timeout: 10000 }).toBe(true);
    await this.page.evaluate((text) => {
      const m = (window as unknown as { monaco?: typeof import("monaco-editor") }).monaco;
      const container = document.querySelector('[data-testid="editorContainer"]');
      const editor = m?.editor.getEditors().find((e) => container?.contains(e.getContainerDomNode()));
      if (!editor) throw new Error("Monaco editor not found");
      editor.setValue(text);
    }, query);
  }

  async clickRunQuery(waitForAnimation = true): Promise<void> {
    await this.clickEditorRun();
    await waitForElementToBeEnabled(this.editorRun);
    if (waitForAnimation) {
      await this.waitForCanvasAnimationToEnd();
    }
  }

  async duplicateGraph(graphName: string): Promise<void> {
    await this.clickSelect();
    await this.clickManage();
    await this.clickTableCheckboxByName(graphName);
    await this.clickDuplicateGraphBtn();
    await this.insertDuplicateGraphInput(`${graphName} (copy)`);
    await this.clickDuplicateGraphConfirm();
    await waitForElementToNotBeVisible(this.deleteConfirm);
  }

  async exportGraphByName(graphName: string): Promise<Download> {
    await this.clickSelect();
    await this.clickManage();
    await this.clickTableCheckboxByName(graphName);
    await this.clickExport();
    const [download] = await Promise.all([
      this.page.waitForEvent("download"),
      this.clickExportConfirm(),
    ]);
    return download;
  }

  /** Open the Upload Data dialog for the given graph (already in Manage panel). */
  async openUploadDialog(graphName: string): Promise<void> {
    await this.clickSelect();
    await this.clickManage();
    await this.clickTableCheckboxByName(graphName);
    await this.clickUploadButton();
    await waitForElementToBeVisible(this.uploadConfirm);
  }

  /** Open the Upload Data dialog for the graph already selected in Manage. */
  async clickUploadButton(): Promise<void> {
    await interactWhenVisible(
      this.uploadBtn,
      (el) => el.click(),
      "Upload Graph Button"
    );
  }

  /** Switch to the given upload tab (dump / csv / cypher). */
  async selectUploadTab(mode: UploadMode): Promise<void> {
    await interactWhenVisible(
      this.uploadTabTrigger(mode),
      (el) => el.click(),
      `Upload Tab ${mode}`
    );
  }

  /** Attach a file (path on disk or in-memory payload) to the Dropzone file input. */
  async setUploadFile(file: string | { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
    await this.uploadFileInput.setInputFiles(file);
  }

  async clickRemoveSelectedCypherFile(): Promise<void> {
    await this.removeSelectedCypherFileButton.click();
  }

  /** Submit the upload form without waiting for the outcome (e.g. a failure that keeps the dialog open). */
  async submitUpload(): Promise<void> {
    await interactWhenVisible(
      this.uploadConfirm,
      (el) => el.click(),
      "Upload Confirm"
    );
  }

  /** Submit the upload form and wait for the dialog to close. */
  async clickUploadConfirm(): Promise<void> {
    await this.submitUpload();
    // Larger CSV/dump uploads can take well over the default ~5s budget to close
    // the dialog, so wait up to ~15s before falling through to the toast wait.
    await waitForElementToNotBeVisible(this.uploadConfirm, 500, 30);
  }

  async clickUploadCancel(): Promise<void> {
    await interactWhenVisible(
      this.uploadCancel,
      (el) => el.click(),
      "Upload Cancel"
    );
  }

  /**
   * Full upload flow: open Manage, select graph, open dialog, switch to the tab
   * for `mode`, attach the file, submit and wait for the success toast. CSV uses
   * a dedicated multi-step flow (see `loadCsvData`) and is intentionally excluded.
   */
  async uploadGraphData(
    graphName: string,
    mode: Exclude<UploadMode, "csv">,
    absoluteFilePath: string
  ): Promise<void> {
    await this.openUploadDialog(graphName);
    // Select the tab for the requested mode. Cypher batch is the default active
    // tab, but selecting it explicitly keeps the helper correct for every mode.
    await this.selectUploadTab(mode);
    await this.setUploadFile(absoluteFilePath);
    await this.clickUploadConfirm();
    await waitForElementToBeVisible(this.toast);
  }

  /**
   * Full "Load CSV" flow: open Manage, select graph, open dialog, switch to the
   * Load CSV tab, upload the CSV to temp storage, replace the starter body with
   * `body`, and Run the `LOAD CSV` query. Waits for the success toast.
   */
  async loadCsvData(
    graphName: string,
    absoluteFilePath: string,
    body: string,
    withHeaders = true
  ): Promise<void> {
    await this.uploadCsvToTemp(graphName, absoluteFilePath);

    if (!withHeaders) {
      await this.loadCsvWithHeadersCheckbox.uncheck();
    }

    // Set the query body via Monaco's model API. Keyboard-based replacement is
    // unreliable here: the editor prefills an example, intercepts select-all, and
    // binds Enter to submit. `window.monaco` is exposed by EditorComponent.
    await this.setLoadCsvBody(body);

    await this.clickLoadCsvRun();
    await waitForElementToBeVisible(this.toast);
  }

  /** Open the dialog on the Load CSV tab and upload the file to temp storage (step 1), landing on the query step. */
  async uploadCsvToTemp(graphName: string, absoluteFilePath: string): Promise<void> {
    await this.openUploadDialog(graphName);
    await this.selectUploadTab("csv");
    await this.setUploadFile(absoluteFilePath);
    await interactWhenVisible(this.csvUploadTempConfirm, (el) => el.click(), "Upload CSV Button");

    // Step 2 (query editor + Run) appears once the CSV is stored.
    await waitForElementToBeVisible(this.loadCsvRunConfirm);
  }

  async clickLoadCsvRun(): Promise<void> {
    await interactWhenVisible(this.loadCsvRunConfirm, (el) => el.click(), "Run LOAD CSV");
  }

  /**
   * Deterministically set the Load CSV query body. Finds the Monaco editor whose
   * container lives inside the `loadCsvQuery` wrapper and calls `setValue`, which
   * fires the React `onChange`. Relies on `window.monaco` exposed by
   * EditorComponent (the editor is bundled, so it is not global by default).
   */
  async setLoadCsvBody(body: string): Promise<void> {
    await this.page.waitForFunction(() => {
      const wrapper = document.querySelector('[data-testid="loadCsvQuery"]');
      const m = (window as unknown as { monaco?: typeof import("monaco-editor") }).monaco;
      return (
        !!m &&
        !!wrapper &&
        m.editor
          .getEditors()
          .some((e) => wrapper.contains(e.getContainerDomNode()))
      );
    });
    await this.page.evaluate((text) => {
      const wrapper = document.querySelector('[data-testid="loadCsvQuery"]');
      const m = (window as unknown as { monaco?: typeof import("monaco-editor") }).monaco;
      const editor = m!.editor
        .getEditors()
        .find((e) => wrapper!.contains(e.getContainerDomNode()));
      if (!editor) throw new Error("Load CSV Monaco editor not found");
      editor.setValue(text);
    }, body);
  }

  async isModifyGraphNameButtonVisible(graphName: string): Promise<boolean> {
    await this.clickSelect();
    await this.clickManage();
    await this.hoverTableRowByName(graphName);
    const isVisible = await this.isVisibleEditButton();
    return isVisible;
  }

  async modifyGraphName(oldName: string, newName: string): Promise<void> {
    // Wait for graph selector to be enabled (graphs loaded)
    await waitForElementToBeEnabled(this.select("Graph"), 1000, 15);
    await this.clickSelect();
    await this.clickManage();
    await this.hoverTableRowByName(oldName);
    await this.clickEditButton();
    await this.fillInput(newName);
    await this.clickSaveButton();
    await waitForElementToNotBeVisible(this.saveButton);
  }

  async selectGraphByName(graphName: string): Promise<void> {
    await this.ensureGraphInfoPanelOpen();
    // Wait for graph selector to be enabled (graphs loaded from API)
    let isEnabled = await waitForElementToBeEnabled(this.select("Graph"), 1000, 15);
    if (!isEnabled) {
      await interactWhenVisible(
        this.reloadList,
        (el) => el.click(),
        "Reload Graphs List"
      );
      isEnabled = await waitForElementToBeEnabled(this.select("Graph"), 1000, 30);
    }
    if (!isEnabled) throw new Error("Graph selector is not enabled after reloading the graph list");

    // Any list refresh (on opening, or the periodic one) that finds only our graph
    // (parallel tests drop theirs) auto-selects it and closes the list, at any
    // point of this flow. So retry on the actual state instead of ordering steps.
    // The trigger shows "Select Graph" when nothing is selected, so that label
    // never proves a graph of the same name is selected.
    const isSelected = async () => graphName !== "Select Graph"
      // Raw text: graph names may carry significant whitespace.
      && await this.select("Graph").textContent() === graphName;
    await expect(async () => {
      if (await isSelected()) {
        if (await this.search().isVisible()) await this.page.keyboard.press("Escape");
        await expect(this.search()).toBeHidden({ timeout: 2000 });
        return;
      }
      if (!(await this.search().isVisible())) await this.select("Graph").click({ timeout: 2000 });
      await expect(this.graphListLoading).toBeHidden({ timeout: 10000 });
      await this.search().fill(graphName, { timeout: 2000 });
      await this.selectItem("Graph", graphName).click({ timeout: 5000 });
      await expect(this.search()).toBeHidden({ timeout: 2000 });
      if (graphName !== "Select Graph") await expect.poll(() => this.select("Graph").textContent(), { timeout: 2000 }).toBe(graphName);
    }).toPass({ timeout: 45000 });
  }

  /** The graph page writes the selection, view and layout to the URL once the selection settles. */
  async waitForSelectedGraphInUrl(graphName: string): Promise<void> {
    await this.page.waitForURL((url) =>
      url.searchParams.get("graph") === graphName && url.searchParams.has("view") && url.searchParams.has("layout"));
  }

  /** The connection ID browser requests must carry in `X-Connection-Id`. */
  async getActiveConnectionId(): Promise<string | undefined> {
    const response = await this.page.request.get(new URL("/api/auth/session", urls.localHost).href);
    if (!response.ok()) throw new Error(`Session request failed with status ${response.status()}`);
    const { activeConnectionId } = await response.json();
    return activeConnectionId;
  }

  async deleteElementsByPosition(
    positions: { x: number; y: number }[]
  ): Promise<void> {
    // Sequential: the delete control appears after the first selection, so an
    // unawaited loop could open the dialog on a partial selection. Shift from the
    // second click on, or each one would replace the selection instead of adding.
    for (const [index, position] of positions.entries()) {
      await this.elementClick(position.x, position.y, index > 0);
    }
    await this.clickDeleteElement();
    await this.clickDeleteElementConfirm();
    await waitForElementToNotBeVisible(this.deleteElementConfirm);
  }

  async deleteElementByName(name: string): Promise<void> {
    await this.searchElementInCanvas(name);
    await this.clickDeleteElement();
    await this.clickDeleteElementConfirm();
    await waitForElementToNotBeVisible(this.deleteElementConfirm);
  }

  async getNotificationToast(): Promise<boolean> {
    const isVisible = await this.isVisibleToast();
    return isVisible;
  }

  async getAnimationControl(): Promise<boolean> {
    const status = await this.getAttributeCanvasElement("data-engine-status");
    return status === "running";
  }

  async getNodeCanvasToolTip(): Promise<string | null> {
    return this.getNodeCanvasToolTipContent();
  }

  // eslint-disable-next-line class-methods-use-this
  async getCanvasTransform(canvasElement: Locator): Promise<any> {
    let transformData = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      transformData = await canvasElement.evaluate(
        (canvas: HTMLCanvasElement) => {
          const rect = canvas.getBoundingClientRect();
          const ctx = canvas.getContext("2d");
          return {
            left: rect.left,
            top: rect.top,
            transform: ctx?.getTransform() || null,
          };
        }
      );

      if (transformData?.transform) return transformData;
      await new Promise((res) => {
        setTimeout(res, 1000);
      });
    }

    throw new Error("Canvas transform data not available!");
  }

  async changeNodePosition(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number
  ): Promise<void> {
    await this.pointAt(fromX, fromY);
    await this.page.mouse.down();
    await this.page.mouse.move(toX, toY);
    await this.page.mouse.up();
  }

  /**
   * Resolves once the canvas box has held still for `frames` animation frames.
   * A selection opens the data panel beside the canvas, which shrinks it over a
   * few frames (expand, then a resize on the next frame, then the canvas's own
   * ResizeObserver); the graph keeps its centre, so a centre read before that
   * ends points beside the node.
   */
  private async waitForCanvasSizeToSettle(frames = 10): Promise<void> {
    await this.canvasElement.evaluate((canvas, stableFrames) => new Promise<void>((resolve) => {
      let last = "";
      let stable = 0;
      const check = () => {
        const { left, top, width, height } = canvas.getBoundingClientRect();
        const box = `${left},${top},${width},${height}`;
        stable = box === last ? stable + 1 : 0;
        last = box;
        if (stable >= stableFrames) resolve();
        else requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    }), frames);
  }

  private async getCanvasCenter(): Promise<{ x: number; y: number }> {
    await this.waitForCanvasSizeToSettle();
    const boundingBox = await this.getBoundingBoxCanvasElement();
    if (!boundingBox) throw new Error("Canvas bounding box not found");
    return {
      x: boundingBox.x + boundingBox.width / 2,
      y: boundingBox.y + boundingBox.height / 2,
    };
  }

  async clickAtCanvasCenter(): Promise<void> {
    const { x, y } = await this.getCanvasCenter();
    await this.page.mouse.click(x, y);
  }

  async hoverAtCanvasCenter(): Promise<void> {
    const { x, y } = await this.getCanvasCenter();
    await this.page.mouse.move(x, y);
  }

  async getQuerySearchListText(): Promise<string[]> {
    // Explicitly open Monaco completion to avoid picking up unrelated UI trees.
    await this.page.keyboard.press("Control+Space");
    await waitForElementToBeVisible(this.querySearchList);
    const elements = this.querySearchListItems;
    const count = await elements.count();
    const texts: string[] = [];

    for (let i = 0; i < count; i += 1) {
      const item = elements.nth(i);
      const text = await interactWhenVisible(
        item,
        (el) => el.textContent(),
        `Query search list item #${i}`
      );
      if (text) texts.push(text.trim());
    }

    return texts;
  }

  /**
   * Returns the text currently shown in the graph selector button, e.g.
   * the selected graph name or "Select Graph" when nothing is selected.
   */
  async getSelectedGraphName(): Promise<string> {
    const text = await this.page.getByTestId("selectGraph").textContent();
    return (text ?? "").trim();
  }

  /**
   * Set a localStorage item directly via page.evaluate.
   * Useful for pre-seeding connection-scoped keys before navigation.
   */
  async setLocalStorageItem(key: string, value: string): Promise<void> {
    await this.page.evaluate(
      ([k, v]) => localStorage.setItem(k, v),
      [key, value],
    );
  }

  private static async boxOf(locator: Locator, name: string): Promise<Box> {
    const box = await locator.boundingBox();
    if (!box) throw new Error(`${name} is not laid out`);
    return box;
  }

  /**
   * Geometry of the Manage Graphs toolbar: the panel that clips it, its action
   * buttons in render order, and the search box that follows them.
   */
  async manageToolbarLayout(): Promise<{
    panel: Box;
    actions: Box[];
    search: Box;
  }> {
    const actions: Box[] = [];
    for (const id of ["deleteGraph", "exportGraph", "uploadGraph", "duplicateGraph"]) {
      actions.push(await GraphPage.boxOf(this.page.getByTestId(id), id));
    }
    return {
      panel: await GraphPage.boxOf(this.manageContent, "Manage Graphs panel"),
      actions,
      search: await GraphPage.boxOf(
        this.searchInputGraphs,
        "Graphs search box",
      ),
    };
  }

  /**
   * Waits for `#dialog`'s open animation (it slides and zooms in) to finish:
   * `boundingBox()` does not wait for animations, so a box taken mid-slide can
   * still poke past the viewport.
   */
  private async waitForDialogSettled(): Promise<void> {
    await this.page.locator("#dialog").waitFor({ state: "visible" });
    await this.page.waitForFunction(() => {
      const dialog = document.querySelector("#dialog");
      return !!dialog && dialog.getAnimations({ subtree: true }).every(animation => animation.playState === "finished");
    });
  }

  /** Geometry of the Delete Graph dialog, the two buttons in its footer, and the viewport holding them. */
  async deleteDialogLayout(): Promise<{
    dialog: Box;
    buttons: Box[];
    viewport: { width: number; height: number };
  }> {
    const viewport = this.page.viewportSize();
    if (!viewport) throw new Error("Headless page has no viewport");
    await this.waitForDialogSettled();
    return {
      dialog: await GraphPage.boxOf(this.page.locator("#dialog"), "Delete Graph dialog"),
      buttons: [
        await GraphPage.boxOf(this.deleteConfirm, "Delete Graph confirm"),
        await GraphPage.boxOf(this.deleteCancel, "Delete Graph cancel"),
      ],
      viewport,
    };
  }

  /**
   * Geometry of the Create New Graph dialog, its name input and footer buttons,
   * everything else laid out inside it, and the viewport.
   */
  async createGraphDialogLayout(): Promise<{
    dialog: Box;
    controls: { input: Box; confirm: Box; cancel: Box };
    children: Box[];
    viewport: { width: number; height: number };
  }> {
    const viewport = this.page.viewportSize();
    if (!viewport) throw new Error("Headless page has no viewport");
    await this.waitForDialogSettled();
    const dialog = this.page.locator("#dialog");
    const children: Box[] = [];
    const boxes = await dialog.locator("button, input, p").all();
    for (const box of boxes) {
      if (!(await box.isVisible())) continue;
      const rect = await box.boundingBox();
      if (rect) children.push(rect);
    }
    return {
      dialog: await GraphPage.boxOf(dialog, "Create New Graph dialog"),
      // boxOf throws when one is missing, so a regression that drops a control fails here.
      controls: {
        input: await GraphPage.boxOf(this.insertInput, "Create Graph name input"),
        confirm: await GraphPage.boxOf(this.createConfirm, "Create Graph confirm"),
        cancel: await GraphPage.boxOf(this.createCancel, "Create Graph cancel"),
      },
      children,
      viewport,
    };
  }

  /**
   * The canvas toolbar's action buttons in render order, plus the row that holds
   * them, so a test can check both the order and where the group sits.
   */
  async canvasToolbarActionLayout(): Promise<{ row: Box; search: Box; actions: { id: string; box: Box }[] }> {
    const group = this.page.getByTestId("elementCanvasToolbarActionGraph");
    const actions: { id: string; box: Box }[] = [];
    for (const button of await group.getByRole("button").all()) {
      const rect = await button.boundingBox();
      if (rect) actions.push({ id: (await button.getAttribute("data-testid")) ?? "", box: rect });
    }
    return {
      row: await GraphPage.boxOf(group.locator("xpath=.."), "Canvas toolbar row"),
      search: await GraphPage.boxOf(this.page.getByTestId("elementCanvasSearchGraph"), "Canvas search box"),
      actions,
    };
  }

  /** Geometry of the maximized query editor and the viewport it has to fit into. */
  async maximizedEditorLayout(): Promise<{
    dialog: Box;
    viewport: { width: number; height: number };
  }> {
    const viewport = this.page.viewportSize();
    if (!viewport) throw new Error("Headless page has no viewport");
    return {
      dialog: await GraphPage.boxOf(this.page.locator("#dialog"), "Maximized editor"),
      viewport,
    };
  }

  /**
   * How many visual lines the maximized editor renders. More than one for a
   * one-line query means the text wrapped rather than running off the side.
   */
  async maximizedEditorVisualLines(): Promise<number> {
    return this.page.locator("#dialog .view-line").count();
  }
}
