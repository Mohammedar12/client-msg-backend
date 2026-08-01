// Kept in sync by hand with app/lib/render.ts — the two services are
// separate npm packages, so this small function is duplicated rather
// than shared through a monorepo package for Phase 1.
function renderTemplate(body, client) {
  return body.replace(/{{\s*(\w+)\s*}}/g, (_match, key) => {
    const value = client ? client[key] : undefined;
    return typeof value === "string" ? value : "";
  });
}

module.exports = { renderTemplate };
