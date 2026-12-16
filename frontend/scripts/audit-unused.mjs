import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// A conservative review aid. It does not delete files or turn candidates into build errors.
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = path.join(packageRoot, "src");
const testsRoot = path.join(packageRoot, "tests");
const normalize = (file) => path.resolve(file).replaceAll("\\", "/");
const relative = (file) => path.relative(packageRoot, file).replaceAll("\\", "/");
const isCode = (file) => /\.[cm]?[jt]sx?$/.test(file) && !file.endsWith(".d.ts");

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : [normalize(file)];
  });
}

const sourceFiles = walk(sourceRoot).filter((file) => isCode(file) || file.endsWith(".css"));
const testFiles = walk(testsRoot).filter(isCode);
const graph = new Map();
const unresolvedLocalImports = [];
const nonLiteralImports = [];

function resolveLocal(specifier, importer) {
  const clean = specifier.split("?")[0];
  const candidate = clean.startsWith("@/")
    ? path.join(sourceRoot, clean.slice(2))
    : clean.startsWith(".")
      ? path.resolve(path.dirname(importer), clean)
      : null;
  if (!candidate) return null;
  return (
    [
      candidate,
      candidate.replace(/\.js$/, ".ts"),
      candidate.replace(/\.js$/, ".tsx"),
      ...[".ts", ".tsx", ".js", ".jsx", ".css", ".d.ts"].map((extension) => candidate + extension),
      path.join(candidate, "index.ts"),
      path.join(candidate, "index.tsx"),
      path.join(candidate, "index.js"),
    ]
      .filter((file) => fs.existsSync(file) && fs.statSync(file).isFile())
      .map(normalize)[0] ?? null
  );
}

for (const file of sourceFiles) {
  const content = fs.readFileSync(file, "utf8");
  const specifiers = [];
  if (file.endsWith(".css")) {
    for (const match of content.matchAll(/@import\s+["']([^"']+)["']/g)) specifiers.push(match[1]);
  } else {
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        if (ts.isStringLiteralLike(node.moduleSpecifier)) specifiers.push(node.moduleSpecifier.text);
      }
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === "require")
      ) {
        if (node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) specifiers.push(node.arguments[0].text);
        else nonLiteralImports.push({ file: relative(file), expression: node.getText(source) });
      }
      if (
        ts.isNewExpression(node) &&
        node.expression.getText(source) === "URL" &&
        node.arguments?.[0] &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        specifiers.push(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  const dependencies = [];
  for (const specifier of specifiers) {
    const resolved = resolveLocal(specifier, file);
    if (resolved) dependencies.push(resolved);
    else if (specifier.startsWith(".") || specifier.startsWith("@/")) {
      unresolvedLocalImports.push({ file: relative(file), specifier });
    }
  }
  graph.set(file, dependencies);
}

const reachable = new Set();
function visitDependency(file) {
  if (reachable.has(file)) return;
  reachable.add(file);
  for (const dependency of graph.get(file) ?? []) visitDependency(dependency);
}
visitDependency(normalize(path.join(sourceRoot, "index.tsx")));

const configFile = path.join(packageRoot, "tsconfig.json");
const config = ts.readConfigFile(configFile, ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, packageRoot);
const program = ts.createProgram([...new Set([...parsed.fileNames, ...sourceFiles.filter(isCode), ...testFiles])], {
  ...parsed.options,
  allowJs: true,
  checkJs: false,
});
const checker = program.getTypeChecker();
const sourcePrefix = normalize(sourceRoot) + "/";
const testPrefix = normalize(testsRoot) + "/";
const checkedFiles = program.getSourceFiles().filter((source) => {
  const file = normalize(source.fileName);
  return !source.isDeclarationFile && (file.startsWith(sourcePrefix) || file.startsWith(testPrefix));
});
const uses = new Map();
const opaqueModules = new Set();
const target = (symbol) => (symbol?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);

for (const source of checkedFiles) {
  function visit(node) {
    // A namespace import or dynamic module load can select exports by a computed
    // key. Retain every export of that module instead of claiming it is dead.
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings) {
      if (ts.isNamespaceImport(node.importClause.namedBindings)) {
        const symbol = checker.getSymbolAtLocation(node.moduleSpecifier);
        if (symbol) opaqueModules.add(symbol);
      }
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0]) {
      const symbol = checker.getSymbolAtLocation(node.arguments[0]);
      if (symbol) opaqueModules.add(symbol);
    }
    if (ts.isIdentifier(node) && !ts.isExportSpecifier(node.parent)) {
      const symbol = target(checker.getSymbolAtLocation(node));
      if (symbol && !symbol.declarations?.some((declaration) => declaration.name === node)) {
        const files = uses.get(symbol) ?? new Set();
        files.add(normalize(source.fileName));
        uses.set(symbol, files);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

const unusedRuntimeExports = [];
const testOnlyRuntimeExports = [];
for (const source of checkedFiles) {
  if (!normalize(source.fileName).startsWith(sourcePrefix)) continue;
  const module = checker.getSymbolAtLocation(source);
  if (!module || opaqueModules.has(module)) continue;
  for (const exported of checker.getExportsOfModule(module)) {
    const symbol = target(exported);
    if (exported.name === "default" || !(symbol.flags & ts.SymbolFlags.Value)) continue;
    const references = [...(uses.get(symbol) ?? [])];
    const declaration = symbol.declarations?.[0];
    const item = {
      file: relative(source.fileName),
      name: exported.name,
      line: declaration
        ? declaration.getSourceFile().getLineAndCharacterOfPosition(declaration.getStart()).line + 1
        : 1,
    };
    if (references.length === 0) unusedRuntimeExports.push(item);
    else if (references.every((file) => file.startsWith(testPrefix))) testOnlyRuntimeExports.push(item);
  }
}

const result = {
  sourceModulesScanned: sourceFiles.length,
  testModulesScanned: testFiles.length,
  unreachableSourceModules: sourceFiles.filter((file) => !reachable.has(file)).map(relative),
  unusedRuntimeExports,
  testOnlyRuntimeExports,
  unresolvedLocalImports,
  nonLiteralImports,
  limitations: [
    "Candidates require review; this command never removes code or fails the build for candidates.",
    "Import reachability is conservative and includes type imports; reachability does not prove runtime use.",
    "Default exports, types and exports of namespace/dynamically imported modules are not classified as unused.",
    "Computed loaders, import.meta.glob, scripts outside src/tests and external consumers require manual checks.",
    "CSS imports and literal worklet/asset URLs are followed; individual selectors and branches are not audited.",
    "Dependencies, public context object fields and backwards compatibility require separate review.",
  ],
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`Scanned ${result.sourceModulesScanned} source modules and ${result.testModulesScanned} test modules.`);
  for (const [title, items] of [
    ["Unreachable source modules", result.unreachableSourceModules],
    ["Unused named runtime export candidates", unusedRuntimeExports],
    ["Runtime exports referenced only by tests", testOnlyRuntimeExports],
    ["Unresolved local imports", unresolvedLocalImports],
    ["Non-literal imports requiring manual review", nonLiteralImports],
  ]) {
    console.log(`\n${title}: ${items.length}`);
    for (const item of items) {
      console.log(typeof item === "string" ? `  ${item}` : `  ${JSON.stringify(item)}`);
    }
  }
  console.log("\nLimitations:");
  for (const limitation of result.limitations) console.log(`  ${limitation}`);
}
