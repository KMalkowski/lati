/** The activity line for a tool call, by the tool's name (Claude's `mcp__lati__ask`, agy's `mcp_lati_ask`, a plain `ask`). */
export function activityFor(toolName: string): string {
  const name = toolName.replace(/^(?:mcp__lati__|mcp_lati_)/, "");
  switch (name) {
    case "WebSearch":
    case "web_search":
    case "search_web":
      return "Searching the web";
    case "WebFetch":
    case "web_fetch":
    case "read_url_content":
      return "Reading a page";
    case "search_claims":
    case "get_claim":
      return "Reading your graph";
    case "add_draft_tree":
      return "Drafting claims";
    case "ask":
      return "Writing a question";
    case "grade":
      return "Grading";
    case "propose_premise":
      return "Finding the missing piece";
    case "change_plan":
      return "Updating your plan";
    default:
      return "Working";
  }
}
