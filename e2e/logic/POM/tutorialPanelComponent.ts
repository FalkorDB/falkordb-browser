/* eslint-disable no-await-in-loop */
import { Locator } from "playwright";
import { expect } from "@playwright/test";
import {
  interactWhenVisible,
  waitForElementToBeVisible,
  waitForElementToNotBeVisible,
} from "@/e2e/infra/utils";
import GraphPage from "./graphPage";

export default class TutorialPanel extends GraphPage {
  private get tutorialSpotlight(): Locator {
    return this.page.getByTestId("tutorialSpotlight");
  }

  private get replayTutorial(): Locator {
    return this.page.getByTestId("replayTutorial");
  }

  private get skipTutorial(): Locator {
    return this.page.getByTestId("skipTutorial");
  }

  get codeCopyButton(): Locator {
    return this.page.getByRole("button", { name: "Copy", exact: true });
  }

  get stepHeading(): Locator {
    return this.page.locator(".fixed.bg-background h3");
  }

  async isTutorialVisible(): Promise<boolean> {
    return waitForElementToBeVisible(this.tutorialSpotlight);
  }

  async isTutorialNotVisible(): Promise<boolean> {
    return waitForElementToNotBeVisible(this.tutorialSpotlight);
  }

  async clickReplayTutorial(): Promise<boolean> {
    return interactWhenVisible(
      this.replayTutorial,
      async (el) => {
        await el.click();
        return true;
      },
      "Replay Tutorial"
    );
  }

  async skip(): Promise<void> {
    await this.skipTutorial.click();
    if (!(await waitForElementToNotBeVisible(this.tutorialSpotlight))) {
      throw new Error("The tutorial stayed open after Skip");
    }
  }

  async changeLocalStorage(value: string): Promise<void> {
    await this.page.evaluate((val) => {
      localStorage.setItem("tutorial", val);
    }, value);
  }

  async clickAtTopLeftCorner(): Promise<void> {
    await this.page.mouse.click(10, 10);
  }

  async temporarilyRemoveGraphSelector(): Promise<() => Promise<void>> {
    await this.page.getByTestId("selectGraph").waitFor({ state: "attached" });
    const saved = await this.page.evaluateHandle(() => {
      const target = document.querySelector('[data-testid="selectGraph"]');
      if (!target?.parentNode) throw new Error("Graph selector is unavailable");
      const parent = target.parentNode;
      const next = target.nextSibling;
      target.remove();
      return { target, parent, next };
    });
    return async () => {
      await saved.evaluate(({ target, parent, next }) => parent.insertBefore(target, next));
      await saved.dispose();
    };
  }

  get nextStepButton(): Locator {
    return this.page.getByTestId("tutorialNext");
  }

  /**
   * Get the current tutorial step title text.
   */
  async getStepTitle(): Promise<string | null> {
    const heading = this.page.locator(".fixed.bg-background h3");
    const isVisible = await waitForElementToBeVisible(heading);
    if (!isVisible) return null;
    return heading.textContent();
  }

  /**
   * Click the "Next" or "Finish" button in the tutorial tooltip.
   */
  async clickNextButton(): Promise<void> {
    const nextBtn = this.page.locator(".fixed.bg-background button").filter({ hasText: /^(Next|Finish)$/ });
    await interactWhenVisible(nextBtn, (el) => el.click(), "Tutorial Next/Finish");
  }

  async waitForTargetOverlay(): Promise<void> {
    await this.page.locator('[data-tutorial-overlay="true"][style*="z-index: 51"]').waitFor({ state: "visible" });
  }

  async scrollTutorialCanvas(deltaY: number): Promise<void> {
    const box = await this.canvasElement.boundingBox();
    if (!box) throw new Error("Tutorial canvas has no bounding box");
    await this.page.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
    await this.page.mouse.wheel(0, deltaY);
  }

  /**
   * The centre of a tutorial target, once a pointer event there reaches it.
   * Uses .first() to mirror document.querySelector when the selector matches
   * several elements (e.g. all 15 preset color buttons). The step panel slides
   * to its new place over 300 ms and can pass over the target meanwhile; an
   * event that lands on the panel is lost, so wait until the panel has settled
   * and the point is clear.
   */
  private async reachableCenter(selector: string): Promise<{ x: number; y: number }> {
    const target = this.page.locator(selector).first();
    await waitForElementToBeVisible(target);
    let center = { x: 0, y: 0 };
    await expect.poll(async () => {
      const box = await target.boundingBox();
      if (!box) return false;
      center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      return this.page.evaluate(({ selector: sel, x, y }) => {
        const panel = document.querySelector(".fixed.bg-background h3")?.closest(".fixed");
        if (panel?.getAnimations().some(animation => animation.playState === "running")) return false;
        const hit = document.elementFromPoint(x, y);
        // The forwarding overlay sits over the target; passthrough steps let events reach it directly.
        return !!hit && (hit.matches('[data-tutorial-overlay="true"][style*="z-index: 51"]')
          || !!document.querySelector(sel)?.contains(hit));
      }, { selector, ...center });
    }, { message: `Tutorial target ${selector} never became reachable` }).toBe(true);
    return center;
  }

  /** Click a tutorial target; the overlay over it forwards the click. */
  async clickTutorialTarget(selector: string): Promise<void> {
    const { x, y } = await this.reachableCenter(selector);
    await this.page.mouse.click(x, y);
  }

  /**
   * Perform a mousedown on the tutorial target element.
   */
  async mousedownTutorialTarget(selector: string): Promise<void> {
    const { x, y } = await this.reachableCenter(selector);
    await this.page.mouse.move(x, y);
    await this.page.mouse.down();
    await this.page.mouse.up();
  }

  /** Move the pointer onto a tutorial target once and leave it resting there. */
  async restPointerOnTutorialTarget(selector: string): Promise<void> {
    const { x, y } = await this.reachableCenter(selector);
    await this.page.mouse.move(x, y);
  }

  /**
   * Hover over a tutorial target element to trigger pointermove/pointerenter.
   * Keeps firing pointermove events (needed to open Radix hover submenus) but
   * exits as soon as a concrete UI condition is met — either the expected
   * submenu element becomes visible or the tutorial advances to the next step —
   * instead of relying purely on fixed-timeout polling.
   */
  async hoverTutorialTarget(
    selector: string,
    nextStepTitle?: string,
    expectVisibleSelector?: string
  ): Promise<void> {
    const { x: cx, y: cy } = await this.reachableCenter(selector);
    const expected = expectVisibleSelector
      ? this.page.locator(expectVisibleSelector).first()
      : null;
    await this.page.mouse.move(cx, cy);
    // Fire additional pointermove events until a concrete condition is met.
    for (let i = 0; i < 10; i++) {
      await this.page.mouse.move(cx + (i % 2), cy);
      // Event-driven: break as soon as the expected submenu element renders.
      if (expected && (await expected.isVisible())) return;
      // Or break once the tutorial has advanced to the next step.
      if (nextStepTitle) {
        const title = await this.getStepTitle();
        if (title?.trim() === nextStepTitle) return;
      }
      await this.page.waitForTimeout(300);
    }
  }

  /**
   * Click on the canvas at multiple positions attempting to hit a node.
   * Returns true if the DataPanel appeared (i.e. a node/edge was clicked).
   */
  async clickCanvasUntilDataPanel(): Promise<boolean> {
    // Use actual node screen positions from the graph so we always hit a node.
    const nodes = await this.getNodesScreenPositions();
    const visibleNodes = nodes.filter((n) => n.isVisible);
    const targets = visibleNodes.length > 0 ? visibleNodes : nodes;

    for (const node of targets) {
      await this.page.mouse.click(node.screenX, node.screenY);
      const dataPanel = this.page.getByTestId("DataPanel");
      const appeared = await waitForElementToBeVisible(dataPanel, 500, 4);
      if (appeared) return true;
    }
    return false;
  }

  /** Close button of the customize-style panel — absent once the panel is closed. */
  public get customizeStyleClose(): Locator {
    return this.page.getByTestId("customizeStyleClose");
  }

  /** The layout dropdown trigger, which is labelled with the active layout. */
  public get layoutControl(): Locator {
    return this.page.getByTestId("layoutControl");
  }

  /**
   * The rename box of the tab the tutorial points at — always the active one,
   * so a stale input on another tab can never be picked up.
   */
  public get activeTabRenameInput(): Locator {
    return this.page.locator(
      '[data-testid="graphSubHeader"] > div[data-active="true"] input[data-testid^="graphTabRename-"]'
    );
  }

  /** The schema canvas the tutorial's schema steps point at. */
  public get schemaView(): Locator {
    return this.page.getByTestId("schemaView");
  }

  /**
   * Wait for a specific step title to appear. Useful after clicking an advance target.
   */
  async waitForStep(title: string, timeout = 10000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const current = await this.getStepTitle();
      if (current?.trim() === title) return;
      await this.page.waitForTimeout(300);
    }
    throw new Error(`Timed out waiting for tutorial step: "${title}"`);
  }

  async selectTrack(index: number): Promise<void> {
    await this.page.getByTestId(`track-${index}`).click();
  }

  async renderedRelationships(): Promise<string[]> {
    return this.page.evaluate(() => {
      const readGraph: unknown = Reflect.get(window, "graph");
      if (typeof readGraph !== "function") return [];
      const graph: unknown = readGraph();
      if (!graph || typeof graph !== "object") return [];
      const links: unknown = "links" in graph ? graph.links
        : "elements" in graph && graph.elements && typeof graph.elements === "object" && "links" in graph.elements
          ? graph.elements.links : undefined;
      if (!Array.isArray(links)) return [];
      const relationships = links.flatMap((link: unknown) =>
        link && typeof link === "object" && "relationship" in link && typeof link.relationship === "string"
          ? [link.relationship] : []);
      return [...new Set(relationships)].sort();
    });
  }

  /**
   * Get list of graphs currently in the Graph selector dropdown via the API.
   */
  async getGraphList(): Promise<string[]> {
    const result = await this.page.evaluate(async () => {
      const res = await fetch("/api/graph/");
      const data = await res.json();
      return data.opts || data || [];
    });
    return result as string[];
  }
}
