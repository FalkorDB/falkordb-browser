export const GRAPH_INFO_TYPES = ["(function)", "(property key)", "(label)", "(relationship type)"] as const;

export type GraphInfoType = typeof GRAPH_INFO_TYPES[number];

const QUERIES: Record<GraphInfoType, string> = {
    "(function)": "CALL dbms.procedures() YIELD name RETURN name AS info",
    "(property key)": "CALL db.propertyKeys() YIELD propertyKey RETURN propertyKey AS info",
    "(label)": "CALL db.labels() YIELD label RETURN label AS info",
    "(relationship type)": "CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType AS info",
};

export function isGraphInfoType(type: string | null): type is GraphInfoType {
    return (GRAPH_INFO_TYPES as readonly (string | null)[]).includes(type);
}

// Always GRAPH.RO_QUERY: GRAPH.QUERY on a missing key creates an empty graph, so a
// metadata read racing a delete would resurrect the graph.
export function readGraphInfo<T>(graph: { roQuery: (query: string) => Promise<T> }, type: GraphInfoType): Promise<T> {
    return graph.roQuery(QUERIES[type]);
}
