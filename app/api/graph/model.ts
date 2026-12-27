/* eslint-disable max-classes-per-file */
/* eslint-disable one-var */
/* eslint-disable no-param-reassign */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Data, DataCell, getMetaStats, GraphData, InfoLabel, InfoRelationship, Label, Link, LinkCell, MemoryValue, Node, NodeCell, PathCell, Relationship, ToastFn, Value } from "@/lib/utils";
import { getConnectionItem, removeConnectionItem } from "@/lib/connection-storage";

// Color palette for node customization
export const STYLE_COLORS = [
  // Reds & Pinks
  "#FB7185", // Rose
  "#F472B6", // Pink
  // Oranges & Ambers
  "#FB923C", // Orange
  "#FBBF24", // Amber
  // Yellows
  "#FDE047", // Yellow
  "#FDE68A", // Light Yellow
  // Greens
  "#86EFAC", // Green
  "#6EE7B7", // Emerald
  // Cyans & Teals
  "#67E8F9", // Cyan
  "#14B8A6", // Teal
  // Blues
  "#60A5FA", // Blue
  "#818CF8", // Indigo
  // Purples
  "#C084FC", // Purple
  "#E9D5FF", // Light Purple
  // Grays
  "#A3A3A3", // Gray
  "#E5E5E5", // Light Gray
];

// Constant for empty display name
export const EMPTY_DISPLAY_NAME: [string, string] = ['', ''];

export const getLabelWithFewestElements = (labels: Label[]): Label =>
  labels.reduce(
    (prev, label) =>
      label.elements.length < prev.elements.length ? label : prev,
    labels[0]
  );

/** localStorage is untrusted input: keep only values that match the style contract. */
const validColor = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v : undefined;

const validSize = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;

/** Drop keys whose value is undefined so they don't overwrite existing defaults when spread. */
const definedOnly = <T extends object>(style: T): Partial<T> =>
  Object.fromEntries(Object.entries(style).filter(([, v]) => v !== undefined)) as Partial<T>;

export const labelStyleKey = (name: string) => `labelStyle_${name}`;
export const relationshipStyleKey = (name: string) => `relationshipStyle_${name}`;

export function loadLabelStyle(label: Label | InfoLabel): void {
  if (typeof window === "undefined") return;

  const storageKey = labelStyleKey(label.name);
  const savedStyle = getConnectionItem(storageKey);

  if (savedStyle) {
    try {
      const { color, size } = JSON.parse(savedStyle);
      label.style = {
        ...label.style,
        ...definedOnly({ color: validColor(color), size: validSize(size) }),
      };
    } catch (e) {
      // Corrupted entry: drop it so it doesn't fail to parse on every load
      removeConnectionItem(storageKey);
    }
  }
}

export function loadRelationshipStyle(relationship: Relationship | InfoRelationship): void {
  if (typeof window === "undefined") return;

  const storageKey = relationshipStyleKey(relationship.name);
  const savedStyle = getConnectionItem(storageKey);

  if (savedStyle) {
    try {
      const { color, width, fontSize, arrowSize } = JSON.parse(savedStyle);
      relationship.style = {
        ...relationship.style,
        ...definedOnly({
          color: validColor(color),
          width: validSize(width),
          fontSize: validSize(fontSize),
          arrowSize: validSize(arrowSize),
        }),
      };
    } catch (e) {
      // Corrupted entry: drop it so it doesn't fail to parse on every load
      removeConnectionItem(storageKey);
    }
  }
}

export class GraphInfo {
  private propertyKeys: string[] | undefined;

  private labels: Map<string, InfoLabel>;

  private relationships: Map<string, InfoRelationship>;

  private memoryUsage: Map<string, MemoryValue>;

  private colors: string[];

  private colorsCounter: number = 0;

  private toast: ToastFn;

  private setIndicator: (indicator: "online" | "offline") => void;

  // Connection this GraphInfo's fallback metadata queries must target, so a
  // mid-build connection switch can't route getMetaStatsCount to another DB.
  private connectionId: string | null | undefined;

  constructor(
    propertyKeys: string[] | undefined,
    labels: Map<string, InfoLabel>,
    relationships: Map<string, InfoRelationship>,
    memoryUsage: Map<string, MemoryValue>,
    toast: ToastFn,
    setIndicator: (indicator: "online" | "offline") => void,
    colors?: string[],
    connectionId?: string | null,
  ) {
    this.propertyKeys = propertyKeys;
    this.labels = labels;
    this.relationships = relationships;
    this.memoryUsage = memoryUsage;
    this.toast = toast;
    this.setIndicator = setIndicator;
    this.colors = [...colors || []];
    this.connectionId = connectionId;
  }


  get PropertyKeys(): string[] | undefined {
    return this.propertyKeys;
  }

  set PropertyKeys(propertyKeys: string[] | undefined) {
    this.propertyKeys = propertyKeys;
  }

  get Labels(): Map<string, InfoLabel> {
    return this.labels;
  }

  set Labels(labels: Map<string, InfoLabel>) {
    this.labels = labels;
  }

  get Relationships(): Map<string, InfoRelationship> {
    return this.relationships;
  }

  get MemoryUsage(): Map<string, MemoryValue> {
    return this.memoryUsage;
  }

  get Colors(): string[] {
    return this.colors;
  }

  public clone(): GraphInfo {
    return new GraphInfo(
      this.propertyKeys,
      new Map(this.labels),
      new Map(this.relationships),
      new Map(this.memoryUsage),
      this.toast,
      this.setIndicator,
      this.colors,
      this.connectionId
    );
  }

  public static empty(
    toast: ToastFn,
    setIndicator: (indicator: "online" | "offline") => void,
    propertyKeys?: string[],
    memoryUsage?: Map<string, MemoryValue>,
    connectionId?: string | null,
  ): GraphInfo {
    return new GraphInfo(
      propertyKeys,
      new Map(),
      new Map(),
      new Map(memoryUsage),
      toast,
      setIndicator,
      undefined,
      connectionId
    );
  }

  public static async create(
    propertyKeys: string[],
    labels: [string, number][],
    relationships: [string, number][],
    memoryUsage: Map<string, MemoryValue>,
    toast: ToastFn,
    setIndicator: (indicator: "online" | "offline") => void,
    connectionId?: string | null,
  ): Promise<GraphInfo> {
    const graphInfo = GraphInfo.empty(toast, setIndicator, propertyKeys, memoryUsage, connectionId);
    await graphInfo.createLabel(labels, "");
    await relationships.reduce(
      (prev, relationship) => prev.then(() => graphInfo.createRelationship(relationship, "")),
      Promise.resolve() as Promise<unknown>
    );

    return graphInfo;
  }

  private async getMetaStatsCount(graphName: string, type: "relationships" | "labels", name: string): Promise<number> {
    const result = await getMetaStats(graphName, this.toast, this.setIndicator, undefined, { connectionId: this.connectionId });

    if (!result) return 0;

    return result[type === "labels" ? 0 : 1].find(([itemName]) => itemName === name)?.[1] || 0;
  }

  public async createLabel(labels: [string, number | undefined][], graphName: string): Promise<InfoLabel[]> {
    return labels.reduce(
      (prev, [label, count]) => prev.then(async (result) => {
        let l = this.labels.get(label);

        if (!l) {
          // eslint-disable-next-line no-await-in-loop
          const resolvedCount = label === "" ? 0 : count ?? await this.getMetaStatsCount(graphName, "labels", label);

          l = {
            name: label,
            style: {
              color: this.getLabelColorValue(this.colorsCounter),
            },
            show: true,
            count: resolvedCount,
          };

          loadLabelStyle(l);

          this.labels.set(label, l);
          this.colorsCounter += 1;
        }

        result.push(l);
        return result;
      }),
      Promise.resolve([] as InfoLabel[])
    );
  }

  public async createRelationship([relationship, count]: [string, number | undefined], graphName: string): Promise<InfoRelationship> {
    let r = this.relationships.get(relationship);

    if (!r) {
      const resolvedCount = count ?? await this.getMetaStatsCount(graphName, "relationships", relationship);

      r = {
        name: relationship,
        show: true,
        style: {
          color: this.getLabelColorValue(this.colorsCounter),
        },
        count: resolvedCount,
      };

      loadRelationshipStyle(r);

      this.relationships.set(relationship, r);
      this.colorsCounter += 1;
    }

    return r;
  }

  /**
   * Deterministic hash (djb2) for generating consistent colors.
   * Based on the algorithm used by neo4j-browser (@neo4j-devtools/word-color).
   */
  private static hashCode(value: number): number {
    const str = value.toString();
    let hash = 0;
    for (let i = 0; i < str.length; i += 1) {
      // eslint-disable-next-line no-bitwise
      hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
  }

  public getLabelColorValue(index: number) {
    if (index < this.colors.length) {
      return this.colors[index];
    }

    // Hash the index three times to get independent values for H, S, L.
    const h1 = GraphInfo.hashCode(index * 6);
    const h2 = GraphInfo.hashCode(h1);
    const h3 = GraphInfo.hashCode(h2);

    const hue = h3 % 360;               // full hue range
    const saturation = (h2 % 36) + 55;   // 55-90%
    const lightness = (h1 % 26) + 45;    // 45-70%

    const newColor = `hsl(${hue}, ${saturation}%, ${lightness}%)`;

    this.colors.push(newColor);

    return newColor;
  }
}

/** Returns true when a DataCell contains the node (`isNode`) or relationship with the given id.
 *  The server numbers nodes and relationships separately, so an id alone can match both.
 *  Handles NodeCell, LinkCell, PathCell, and homogeneous arrays of each.
 *  PathCell members live inside `.nodes[]` / `.edges[]` and have no top-level `id`. */
function cellContainsElement(cell: DataCell, elementId: number, isNode: boolean): boolean {
  if (!cell || typeof cell !== "object") return false;
  if (Array.isArray(cell)) return cell.some((c) => cellContainsElement(c as DataCell, elementId, isNode));
  if ("nodes" in cell && Array.isArray((cell as PathCell).nodes)) {
    const path = cell as PathCell;
    return (isNode ? path.nodes : path.edges ?? []).some((e) => e.id === elementId);
  }
  return (isNode ? "labels" : "relationshipType") in cell && (cell as NodeCell | LinkCell).id === elementId;
}

/** Type guard: a NodeCell always carries a `labels` array. */
function isNodeCell(cell: NodeCell | LinkCell): cell is NodeCell {
  return "labels" in cell;
}

/** Type guard: a LinkCell carries `relationshipType` but no `labels`. */
function isLinkCell(cell: NodeCell | LinkCell): cell is LinkCell {
  return !("labels" in cell);
}

export class Graph {
  private topologyVersion = 0;

  get TopologyVersion(): number {
    return this.topologyVersion;
  }

  private id: string;

  private columns: string[];

  private data: Data;

  private currentLimit: number;

  private labels: Label[];

  private relationships: Relationship[];

  private elements: GraphData;

  private labelsMap: Map<string, Label>;

  private relationshipsMap: Map<string, Relationship>;

  private nodesMap: Map<number, Node>;

  private linksMap: Map<number, Link>;

  private graphInfo: GraphInfo;

  private showPropertyKeyPrefix: boolean = false;

  private constructor(
    id: string,
    labels: Label[],
    relationships: Relationship[],
    elements: GraphData,
    labelsMap: Map<string, Label>,
    relationshipsMap: Map<string, Relationship>,
    nodesMap: Map<number, Node>,
    linksMap: Map<number, Link>,
    showPropertyKeyPrefix?: boolean,
    currentLimit?: number,
    graphInfo?: GraphInfo
  ) {
    this.id = id;
    this.columns = [];
    this.data = [];
    this.labels = labels;
    this.relationships = relationships;
    this.elements = elements;
    this.labelsMap = labelsMap;
    this.relationshipsMap = relationshipsMap;
    this.nodesMap = nodesMap;
    this.linksMap = linksMap;
    this.showPropertyKeyPrefix = showPropertyKeyPrefix || false;
    this.currentLimit = currentLimit || 0;
    this.graphInfo = graphInfo || GraphInfo.empty(
      (props) => { console.error("Graph toast fallback:", props); },
      () => { console.error("Graph setIndicator fallback called on empty graph"); }
    );
  }

  get Id(): string {
    return this.id;
  }

  get CurrentLimit(): number {
    return this.currentLimit;
  }

  get Labels(): Label[] {
    return this.labels;
  }

  set Labels(labels: Label[]) {
    this.labels = labels;
  }

  get LabelsMap(): Map<string, Label> {
    return this.labelsMap;
  }

  get Relationships(): Relationship[] {
    return this.relationships;
  }

  set Relationships(relationships: Relationship[]) {
    this.relationships = relationships;
  }

  get RelationshipsMap(): Map<string, Relationship> {
    return this.relationshipsMap;
  }

  get NodesMap(): Map<number, Node> {
    return this.nodesMap;
  }

  get LinksMap(): Map<number, Link> {
    return this.linksMap;
  }

  get Elements(): GraphData {
    return this.elements;
  }

  set Elements(elements: GraphData) {
    this.elements = elements;
    this.topologyVersion += 1;
  }

  get Columns(): string[] {
    return this.columns;
  }

  get Data(): Data {
    return this.data;
  }

  set Data(data: Data) {
    this.data = data;
  }

  get GraphInfo(): GraphInfo {
    return this.graphInfo;
  }

  set GraphInfo(graphInfo: GraphInfo) {
    this.graphInfo = graphInfo;
  }

  /** Returns a shallow copy of this Graph with the same references to all internal
   *  collections. Use this to create a new object identity (for React state updates)
   *  without re-parsing the graph data. */
  public clone(): Graph {
    const g = new Graph(
      this.id, this.labels, this.relationships, this.elements,
      this.labelsMap, this.relationshipsMap, this.nodesMap, this.linksMap,
      this.showPropertyKeyPrefix, this.currentLimit, this.graphInfo
    );
    g.columns = this.columns;
    g.data = this.data;
    return g;
  }

  get ShowPropertyKeyPrefix(): boolean {
    return this.showPropertyKeyPrefix;
  }

  public getElements(): (Node | Link)[] {
    return [...this.elements.nodes, ...this.elements.links];
  }

  public static empty(
    graphName?: string,
    showPropertyKeyPrefix?: boolean,
    currentLimit?: number,
    graphInfo?: GraphInfo
  ): Graph {
    return new Graph(
      graphName || "",
      [],
      [],
      { nodes: [], links: [] },
      new Map<string, Label>(),
      new Map<string, Relationship>(),
      new Map<number, Node>(),
      new Map<number, Link>(),
      showPropertyKeyPrefix,
      currentLimit,
      graphInfo
    );
  }

  public static async create(
    id: string,
    results: { data: Data; headers?: string[] },
    showPropertyKeyPrefix: boolean,
    currentLimit: number,
    graphInfo?: GraphInfo,
  ): Promise<Graph> {
    const graph = Graph.empty(
      id,
      showPropertyKeyPrefix,
      currentLimit,
      graphInfo
    );
    await graph.extend(results);
    return graph;
  }

  public calculateLinkCurve(link: Link, existingLinks: Link[] = []): number {
    const start = link.source;
    const end = link.target;

    // Find all links between the same nodes (including new links being added)
    const allLinks = [...this.elements.links, ...existingLinks];
    const sameNodesLinks = allLinks.filter(
      (l) =>
        (l.source === start && l.target === end) ||
        (l.target === start && l.source === end)
    );

    let index = sameNodesLinks.findIndex((l) => l.id === link.id);
    index = index === -1 ? sameNodesLinks.length : index;

    const even = index % 2 === 0;
    let curve;

    if (start === end) {
      if (even) {
        curve = Math.floor(-(index / 2)) - 3;
      } else {
        curve = Math.floor((index + 1) / 2) + 2;
      }
    } else if (even) {
      curve = Math.floor(-(index / 2));
    } else {
      curve = Math.floor((index + 1) / 2);
    }

    return curve * 0.4;
  }

  public async extendNode(
    cell: NodeCell,
    collapsed: boolean,
    isColor = false
  ) {
    const labels = await this.createLabel(
      cell.labels.length === 0 ? [""] : cell.labels
    );
    const currentNode = this.nodesMap.get(cell.id);

    if (!currentNode) {
      const mainLabel = getLabelWithFewestElements(labels);
      const node: Node = {
        id: cell.id,
        labels: labels.map((l) => l.name),
        color: isColor ? mainLabel.style.color : "",
        visible: true,
        expand: false,
        collapsed,
        size: mainLabel.style.size,
        data: {},
      };
      Object.entries(cell.properties).forEach(([key, value]) => {
        node.data[key] = value;
      });
      this.nodesMap.set(cell.id, node);
      this.elements.nodes.push(node);
      labels.forEach((l) => {
        l.elements.push(node);
      });
      return node;
    }

    if (currentNode.data.fake) {
      currentNode.id = cell.id;
      currentNode.labels = labels.map((l) => l.name);
      const mainLabel = getLabelWithFewestElements(labels);
      currentNode.color = isColor
        ? mainLabel.style.color
        : "";
      currentNode.expand = false;
      currentNode.collapsed = collapsed;
      currentNode.size = mainLabel.style.size;
      Object.entries(cell.properties).forEach(([key, value]) => {
        currentNode.data[key] = value;
      });
      labels.forEach((l) => {
        l.elements.push(currentNode);
      });
      const emptyCategory = this.labelsMap.get("");

      if (emptyCategory) {
        emptyCategory.elements.splice(
          emptyCategory.elements.findIndex((e) => e.id === currentNode.id),
          1
        );
      }

      delete currentNode.data.fake;

      return currentNode;
    }

    // Node already exists
    return undefined;
  }

  public async extendEdge(
    cell: LinkCell,
    collapsed: boolean,
    isColor = false
  ) {
    const relation = await this.createRelationship(cell.relationshipType);
    const currentEdge = this.linksMap.get(cell.id);

    if (!currentEdge) {
      let label: Label;
      let link: Link;

      if (cell.sourceId === cell.destinationId) {
        let source = this.nodesMap.get(cell.sourceId);

        if (!source) {
          [label] = await this.createLabel([""]);
          source = {
            id: cell.sourceId,
            labels: [label.name],
            color: isColor ? label.style.color : "",
            expand: false,
            collapsed,
            visible: true,
            size: label.style.size,
            data: {
              fake: true
            },
          };

          label.elements.push(source);
          this.nodesMap.set(cell.sourceId, source);
          this.elements.nodes.push(source);
        }

        link = {
          id: cell.id,
          source: cell.sourceId,
          target: cell.destinationId,
          relationship: cell.relationshipType,
          color: relation.style.color,
          width: relation.style.width,
          fontSize: relation.style.fontSize,
          arrowSize: relation.style.arrowSize,
          expand: false,
          collapsed,
          visible: true,
          data: {},
        };
      } else {
        let source = this.nodesMap.get(cell.sourceId);
        let target = this.nodesMap.get(cell.destinationId);

        if (!source || !target) {
          [label] = await this.createLabel([""]);
        }

        if (!source) {
          source = {
            id: cell.sourceId,
            labels: [label!.name],
            color: isColor ? label!.style.color : "",
            expand: false,
            collapsed,
            visible: true,
            size: label!.style.size,
            data: {
              fake: true
            },
          };

          label!.elements.push(source);
          this.nodesMap.set(cell.sourceId, source);
          this.elements.nodes.push(source);
        }

        if (!target) {
          target = {
            id: cell.destinationId,
            labels: [label!.name],
            color: isColor ? label!.style.color : "",
            expand: false,
            collapsed,
            visible: true,
            size: label!.style.size,
            data: {
              fake: true
            },
          };

          label!.elements.push(target);
          this.nodesMap.set(cell.destinationId, target);
          this.elements.nodes.push(target);
        }

        link = {
          id: cell.id,
          source: cell.sourceId,
          target: cell.destinationId,
          relationship: cell.relationshipType,
          color: relation.style.color,
          width: relation.style.width,
          fontSize: relation.style.fontSize,
          arrowSize: relation.style.arrowSize,
          expand: false,
          collapsed,
          visible: true,
          data: {},
        };
      }

      Object.entries(cell.properties).forEach(([key, value]) => {
        link.data[key] = value;
      });

      this.linksMap.set(cell.id, link);
      this.elements.links.push(link);
      this.topologyVersion += 1;
      relation.elements.push(link);
      return link;
    }

    // Edge already exists
    return undefined;
  }

  public async extendCell(cell: any, collapsed: boolean) {
    if (Array.isArray(cell.nodes)) {
      const pathCell = cell as PathCell;
      const nodes = await Promise.all(
        pathCell.nodes.map((node) =>
          this.extendNode(node, collapsed)
        )
      );
      const edges = await Promise.all(
        (pathCell.edges ?? []).map((edge) =>
          this.extendEdge(edge, collapsed)
        )
      );
      return [...nodes, ...edges].filter((el): el is Node | Link => el !== undefined);
    }

    if (cell.relationshipType) {
      return this.extendEdge(cell, collapsed);
    }

    if (cell.labels) {
      return this.extendNode(cell, collapsed);
    }

    return undefined;
  }

  public async extend(
    results: { data: Data; headers?: string[] },
    collapsed = false,
    isMerge = false
  ): Promise<(Node | Link)[]> {
    const newElements: (Node | Link)[] = [];
    const { data, headers } = results;

    if (data?.length) {
      if (data[0] instanceof Object) {
        const ordered = [...new Set(headers ?? [])];
        data.forEach((row) => {
          Object.keys(row).forEach((key) => {
            if (!ordered.includes(key)) ordered.push(key);
          });
        });
        this.columns = isMerge
          ? [...new Set([...this.columns, ...ordered])]
          : ordered;
      }

      if (isMerge) {
        // Only add rows that don't already exist
        const existingRowsSet = new Set(this.data.map(row => JSON.stringify(row)));
        const newRows = data.filter(row => !existingRowsSet.has(JSON.stringify(row)));
        this.data = [...this.data, ...newRows];
      } else {
        this.data = [...this.data, ...data];
      }
    }

    if (!data || data.length === 0) return [];

    await data.reduce(
      (rowPrev, row) => rowPrev.then(() =>
        Object.values(row).reduce(
          (cellPrev, cell) => cellPrev.then(async () => {
            if (Array.isArray(cell) && cell.length > 0 && cell[0] instanceof Object) {
              await cell.reduce(
                (cPrev: Promise<void>, c: any) => cPrev.then(async () => {
                  const elements = await this.extendCell(c, collapsed);
                  if (elements) {
                    if (Array.isArray(elements)) {
                      newElements.push(...elements);
                    } else {
                      newElements.push(elements);
                    }
                  }
                }),
                Promise.resolve()
              );
            } else if (cell instanceof Object) {
              const elements = await this.extendCell(cell, collapsed);
              if (elements) {
                if (Array.isArray(elements)) {
                  newElements.push(...elements);
                } else {
                  newElements.push(elements);
                }
              }
            }
          }),
          Promise.resolve()
        )
      ),
      Promise.resolve()
    );

    this.nodesMap = new Map<number, Node>(this.elements.nodes.map((n) => [n.id, n]));
    this.linksMap = new Map<number, Link>(this.elements.links.map((l) => [l.id, l]));

    await newElements
      .filter((element): element is Node => !!element && "labels" in element)
      .reduce(
        (prev, node) => prev.then(async () => {
          const resolvedLabels = await node.labels.reduce(
            (lPrev, l) => lPrev.then(async (acc) => {
              acc.push(this.labelsMap.get(l) || (await this.createLabel([l]))[0]);
              return acc;
            }),
            Promise.resolve([] as Label[])
          );
          const label = getLabelWithFewestElements(resolvedLabels);
          // Use custom color if available, otherwise use default label color
          node.color = label.style.color;
        }),
        Promise.resolve()
      );

    // remove empty category if there are no more empty nodes category
    const emptyCategory = this.labelsMap.get("");
    if (emptyCategory?.elements.length === 0) {
      this.labels = this.labels.filter((c) => c.name !== "");
      this.labelsMap.delete("");
      this.graphInfo.Labels.delete("");
    }

    return newElements;
  }

  public async createLabel(labels: string[], node?: Node): Promise<Label[]> {
    return labels.reduce(
      (prev, label) => prev.then(async (result) => {
        let l = this.labelsMap.get(label);

        if (!l) {
          const [infoLabel] = await this.graphInfo.createLabel([[label, undefined]], this.id);

          // Re-check after await: a concurrent call may have already inserted this label
          l = this.labelsMap.get(label);
          if (!l) {
            l = {
              ...infoLabel,
              elements: [],
            };

            this.labelsMap.set(l.name, l);
            this.labels.push(l);
          }
        }

        if (node) {
          l.elements.push(node);
        }

        result.push(l);
        return result;
      }),
      Promise.resolve([] as Label[])
    );
  }

  public async createRelationship(relationship: string): Promise<Relationship> {
    let r = this.relationshipsMap.get(relationship);

    if (!r) {
      const infoRelationship = await this.graphInfo.createRelationship([relationship, undefined], this.id);

      // Re-check after await: a concurrent call may have already inserted this relationship
      r = this.relationshipsMap.get(relationship);
      if (!r) {
        r = {
          ...infoRelationship,
          elements: [],
        };
        this.relationshipsMap.set(r.name, r);
        this.relationships.push(r);
      }
    }

    return r;
  }

  public visibleLinks(visible: boolean) {
    this.elements.links.forEach((link) => {
      const rel = this.relationshipsMap.get(link.relationship);
      if (!rel) {
        // eslint-disable-next-line no-param-reassign
        link.visible = false;
        return;
      }
      if (
        rel.show &&
        visible &&
        this.nodesMap.get(link.source)?.visible &&
        this.nodesMap.get(link.target)?.visible
      ) {
        // eslint-disable-next-line no-param-reassign
        link.visible = true;
      }

      if (
        !visible &&
        (this.nodesMap.get(link.source)?.visible ===
          false ||
          this.nodesMap.get(link.target)?.visible ===
          false)
      ) {
        // eslint-disable-next-line no-param-reassign
        link.visible = false;
      }
    });
  }

  public removeLinks(ids: number[] = []): Relationship[] {
    this.topologyVersion += 1;
    const links = this.elements.links.filter(
      (link) => ids.includes(link.source) || ids.includes(link.target)
    );

    this.elements = {
      nodes: this.elements.nodes,
      links: this.elements.links
        .map((link) => {
          // Keep the link if it's not connected to any of the given ids AND both endpoints exist
          if (
            (ids.length !== 0 && !links.includes(link)) ||
            (this.nodesMap.has(link.source) &&
              this.nodesMap.has(link.target))
          ) {
            // But still remove collapsed links connected to the given ids
            if (link.collapsed && links.includes(link)) {
              // fall through to removal below
            } else {
              return link;
            }
          }

          const category = this.relationshipsMap.get(link.relationship);

          if (category) {
            category.elements = category.elements.filter(
              (e) => e.id !== link.id
            );

            if (category.elements.length === 0) {
              this.relationships.splice(
                this.relationships.findIndex((c) => c.name === category.name),
                1
              );
              this.relationshipsMap.delete(category.name);
            }
          }

          this.linksMap.delete(link.id);

          return undefined;
        })
        .filter((link) => link !== undefined),
    };

    return this.relationships;
  }

  public removeElements(elements: (Node | Link)[]) {
    this.topologyVersion += 1;
    elements.forEach((element) => {
      const { id } = element;
      const type = "labels" in element;

      if (type) {
        this.elements.nodes.splice(
          this.elements.nodes.findIndex((n) => n.id === id),
          1
        );
        this.nodesMap.delete(id);
        const category = this.labelsMap.get(element.labels[0]);

        if (category) {
          category.elements = category.elements.filter((e) => e.id !== id);
          if (category.elements.length === 0) {
            this.labels.splice(
              this.labels.findIndex((c) => c.name === category.name),
              1
            );
            this.labelsMap.delete(category.name);
          }
        }
      } else {
        this.elements.links.splice(
          this.elements.links.findIndex((l) => l.id === id),
          1
        );
        this.linksMap.delete(id);
        const category = this.relationshipsMap.get(element.relationship);

        if (category) {
          category.elements = category.elements.filter((e) => e.id !== id);
          if (category.elements.length === 0) {
            this.relationships.splice(
              this.relationships.findIndex((c) => c.name === category.name),
              1
            );
            this.relationshipsMap.delete(category.name);
          }
        }
      }
    });

    const nodes = elements.filter((n): n is Node => "labels" in n);
    const links = elements.filter((l): l is Link => "source" in l);

    this.elements = {
      nodes: this.elements.nodes.filter(
        (node) => !nodes.some((n) => n.id === node.id)
      ),
      links: this.elements.links.filter(
        (link) => !links.some((l) => l.id === link.id)
      ),
    };

    this.data = this.data
      .map((row) => {
        const newRow = Object.entries(row).map(([key, cell]) => {
          if (
            cell &&
            typeof cell === "object" &&
            elements.some((element) => cellContainsElement(cell, element.id, "labels" in element))
          ) {
            return [key, undefined];
          }
          return [key, cell];
        });

        if (newRow.every(([, cell]) => cell === undefined)) {
          return undefined;
        }

        return Object.fromEntries(newRow);
      })
      .filter((row) => row !== undefined);
    this.columns = this.columns.filter((column) => this.data.some((row) => column in row));
  }

  public async removeLabel(label: string, selectedElement: Node, updateData = true) {
    if (updateData) {
      this.Data = this.Data.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, cell]) => {
            if (!cell || typeof cell !== "object") return [key, cell];

            // PathCell: update labels on the matching node within the path.
            if (!Array.isArray(cell) && "nodes" in cell && Array.isArray((cell as PathCell).nodes)) {
              const path = cell as PathCell;
              if (!path.nodes.some((n) => n.id === selectedElement.id)) return [key, cell];
              return [key, {
                ...path,
                nodes: path.nodes.map((n) =>
                  n.id === selectedElement.id
                    ? { ...n, labels: n.labels.filter((l) => l !== label) }
                    : n
                ),
              }];
            }

            // NodeCell / NodeCell[] (label edits never apply to LinkCell)
            const cellToCheck = Array.isArray(cell) && cell.length > 0 ? cell[0] : cell;
            if (
              cellToCheck &&
              typeof cellToCheck === "object" &&
              cellContainsElement(cell, selectedElement.id, true) &&
              "labels" in cellToCheck
            ) {
              // Use map + spread so only the matching node is updated immutably;
              // a plain forEach on a shallow copy would mutate all nodes' labels.
              const newCell = Array.isArray(cell)
                ? (cell as NodeCell[]).map(c => c.id === selectedElement.id
                    ? { ...c, labels: c.labels.filter((l: string) => l !== label) }
                    : { ...c })
                : { ...cell as NodeCell, labels: (cell as NodeCell).labels.filter((l: string) => l !== label) };
              return [key, newCell];
            }

            return [key, cell];
          })
        )
      );
    }

    const category = this.LabelsMap.get(label);

    if (category) {
      category.elements = category.elements.filter(
        (element) => element.id !== selectedElement.id
      );

      if (category.elements.length === 0) {
        this.Labels.splice(
          this.Labels.findIndex((c) => c.name === category.name),
          1
        );

        this.LabelsMap.delete(category.name);
      }
    }

    selectedElement.labels.splice(
      selectedElement.labels.findIndex((l) => l === label),
      1
    );

    if (selectedElement.labels.length === 0) {
      const [emptyCategory] = await this.createLabel([""], selectedElement);
      selectedElement.labels.push(emptyCategory.name);
      const { color, size } = emptyCategory.style;
      selectedElement.color = color;
      selectedElement.size = size;
    } else {
      // Update node color to reflect the remaining label
      const remainingLabel = this.LabelsMap.get(getLabelWithFewestElements(selectedElement.labels.map(l => this.LabelsMap.get(l)).filter(l => !!l)).name);

      if (remainingLabel) {
        const { color, size } = remainingLabel.style;

        selectedElement.color = color;
        selectedElement.size = size;
      }
    }
  }

  public async addLabel(
    label: string,
    selectedElement: Node,
    updateData = true
  ): Promise<Label[]> {
    const [category] = await this.createLabel([label], selectedElement);

    if (updateData) {
      this.Data = this.Data.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, cell]) => {
            if (!cell || typeof cell !== "object") return [key, cell];

            // PathCell: push the new label onto the matching node within the path.
            if (!Array.isArray(cell) && "nodes" in cell && Array.isArray((cell as PathCell).nodes)) {
              const path = cell as PathCell;
              if (!path.nodes.some((n) => n.id === selectedElement.id)) return [key, cell];
              return [key, {
                ...path,
                nodes: path.nodes.map((n) =>
                  n.id === selectedElement.id
                    ? { ...n, labels: [...n.labels, label] }
                    : n
                ),
              }];
            }

            // NodeCell / NodeCell[]
            const cellToCheck = Array.isArray(cell) && cell.length > 0 ? cell[0] : cell;
            if (
              cellToCheck &&
              typeof cellToCheck === "object" &&
              cellContainsElement(cell, selectedElement.id, true) &&
              "labels" in cellToCheck
            ) {
              // Spread labels to avoid mutating the original array (shallow copy
              // of NodeCell keeps the reference); only apply to the matching node.
              const newCell = Array.isArray(cell)
                ? (cell as NodeCell[]).map(c => c.id === selectedElement.id
                    ? { ...c, labels: [...c.labels, label] }
                    : { ...c })
                : { ...cell as NodeCell, labels: [...(cell as NodeCell).labels, label] };
              return [key, newCell];
            }

            return [key, cell];
          })
        )
      );
    }

    const emptyCategoryIndex = selectedElement.labels.findIndex(
      (c) => c === ""
    );

    if (emptyCategoryIndex !== -1) {
      // Not removeLabel: once it empties the node's labels it recreates the empty
      // category, which would come back after the new label is added.
      selectedElement.labels.splice(emptyCategoryIndex, 1);

      const emptyCategory = this.labelsMap.get("");

      if (emptyCategory) {
        emptyCategory.elements = emptyCategory.elements.filter(
          (e) => e.id !== selectedElement.id
        );

        if (emptyCategory.elements.length === 0) {
          this.labels.splice(
            this.labels.findIndex((c) => c.name === emptyCategory.name),
            1
          );
          this.labelsMap.delete(emptyCategory.name);
        }
      }
    }

    selectedElement.labels.push(label);

    const { color, size } = category.style;

    selectedElement.color = color;
    selectedElement.size = size;

    return this.labels;
  }

  public removeProperty(key: string, id: number, type: boolean) {
    this.Data = this.Data.map((row) => {
      const newRow = Object.entries(row).map(([k, cell]) => {
        if (!cell || typeof cell !== "object") return [k, cell];

        // PathCell: delete the property from the matching node or edge inside the path.
        if (!Array.isArray(cell) && "nodes" in cell && Array.isArray((cell as PathCell).nodes)) {
          const path = cell as PathCell;
          const nodeIdx = path.nodes.findIndex((n) => n.id === id);
          if (nodeIdx !== -1) {
            const updatedProps = { ...path.nodes[nodeIdx].properties };
            delete updatedProps[key];
            return [k, { ...path, nodes: path.nodes.map((n, i) => i === nodeIdx ? { ...n, properties: updatedProps } : n) }];
          }
          const edgeIdx = (path.edges ?? []).findIndex((e) => e.id === id);
          if (edgeIdx !== -1) {
            const updatedProps = { ...path.edges![edgeIdx].properties };
            delete updatedProps[key];
            return [k, { ...path, edges: path.edges!.map((e, i) => i === edgeIdx ? { ...e, properties: updatedProps } : e) }];
          }
          return [k, cell];
        }

        // NodeCell / NodeCell[] / LinkCell / LinkCell[]
        // 'id' in cellToCheck narrows from DataCell to NodeCell | LinkCell so the
        // type guards receive a correctly-typed argument without a pre-cast.
        const cellToCheck = Array.isArray(cell) && cell.length > 0 ? cell[0] : cell;
        if (
          cellToCheck &&
          typeof cellToCheck === "object" &&
          'id' in cellToCheck &&
          cellContainsElement(cell, id, type) &&
          (type ? isNodeCell(cellToCheck) : isLinkCell(cellToCheck))
        ) {
          if (Array.isArray(cell)) {
            cell.forEach(c => 'id' in c && c.id === id && delete (c as NodeCell | LinkCell).properties[key]);
          } else delete cellToCheck.properties[key];

          return [k, cell];
        }

        return [k, cell];
      });
      return Object.fromEntries(newRow);
    });
  }

  public setProperty(key: string, val: Value, id: number, type: boolean) {
    this.Data = this.Data.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, cell]) => {
          if (!cell || typeof cell !== "object") return [k, cell];

          // PathCell: update the matching node or edge inside the path.
          if (!Array.isArray(cell) && "nodes" in cell && Array.isArray((cell as PathCell).nodes)) {
            const path = cell as PathCell;
            if (path.nodes.some((n) => n.id === id)) {
              return [k, { ...path, nodes: path.nodes.map((n) => n.id === id ? { ...n, properties: { ...n.properties, [key]: val } } : n) }];
            }
            if (path.edges?.some((e) => e.id === id)) {
              return [k, { ...path, edges: path.edges!.map((e) => e.id === id ? { ...e, properties: { ...e.properties, [key]: val } } : e) }];
            }
            return [k, cell];
          }

          // NodeCell[] / LinkCell[]: map to avoid mutating the original array.
          // Apply the same type guard used for single cells so a node id that
          // collides with an edge id (or vice versa) in the same row is not updated.
          // 'id' in c narrows from DataCell to NodeCell | LinkCell before matchFn.
          if (Array.isArray(cell)) {
            const matchFn = (c: NodeCell | LinkCell) =>
              c.id === id && (type ? isNodeCell(c) : isLinkCell(c));
            if (!cell.some(c => 'id' in c && matchFn(c))) return [k, cell];
            return [k, cell.map(c => 'id' in c && matchFn(c)
              ? { ...c, properties: { ...c.properties, [key]: val } }
              : c)];
          }

          // Single NodeCell / LinkCell: 'id' in narrows cell to NodeCell | LinkCell.
          if ('id' in cell && cell.id === id && (type ? isNodeCell(cell) : isLinkCell(cell))) {
            return [k, { ...cell, properties: { ...cell.properties, [key]: val } }];
          }

          return [k, cell];
        })
      )
    );
  }
}
