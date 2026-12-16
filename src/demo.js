// Sample workspace used when running in a plain browser (npm run dev).
export const demoFiles = {
  "src/main.ts": `import { createApp } from './app';\nimport { config } from './config';\n\n/**\n * Application entry point.\n * Initialize the runtime and start the HTTP server.\n */\nexport async function bootstrap(): Promise<void> {\n    const app = await createApp(config);\n    const { port, host } = config.server;\n\n    await app.listen({ port, host });\n\n    console.info(\n        \`Server listening on http://\${host}:\${port}\`\n    );\n}\n\nbootstrap().catch((error: Error) => {\n    console.error('Failed to start application', error);\n    process.exitCode = 1;\n});\n`,
  "src/app.ts": `import { createServer } from 'node:http';\n\nexport async function createApp(config: unknown) {\n    const server = createServer((req, res) => {\n        res.end('Hello from VEKT');\n    });\n    return server;\n}\n`,
  "src/config.ts": `export const config = {\n    server: { host: 'localhost', port: 3000 },\n    debug: false\n};\n`,
  "src/utils/logger.ts": `export const log = (message: string) => console.log(message);\n`,
  "src/styles.css": `body {\n    background: #18191d;\n    color: #e9e9ef;\n}\n`,
  "hardware/counter.sv": `module counter #(parameter WIDTH = 8) (\n    input logic clk, reset,\n    output logic [WIDTH-1:0] count\n);\n    always_ff @(posedge clk) begin\n        if (reset) count <= '0;\n        else count <= count + 1'b1;\n    end\nendmodule\n`,
  "scripts/build.py": `from pathlib import Path\n\ndef build():\n    print('Building workspace')\n\nif __name__ == '__main__':\n    build()\n`,
  "tests/app.test.ts": `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('works', () => assert.equal(2 + 2, 4));\n`,
  ".gitignore": "node_modules/\ndist/\n",
  "package.json": '{\n  "name": "atlas",\n  "version": "1.0.0",\n  "type": "module"\n}\n',
  "README.md": "# Atlas\n\nA sample workspace for VEKT IDE.\n",
  "tsconfig.json": '{\n  "compilerOptions": { "strict": true, "target": "ES2022" }\n}\n',
};
export const demoFolders = new Set(["src", "src/utils", "hardware", "scripts", "tests"]);
export async function demoInvoke(name, args = {}) {
  const p = args.path || "";
  switch (name) {
    case "workspace_open":
      return "C:\\Projects\\atlas";
    case "workspace_list": {
      const prefix = p ? p + "/" : "";
      return [...new Set([...demoFolders, ...Object.keys(demoFiles)])]
        .filter((x) => x.startsWith(prefix) && !x.slice(prefix.length).includes("/") && x !== p)
        .map((x) => ({ path: x, name: x.split("/").pop(), dir: demoFolders.has(x) }))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    }
    case "file_read":
      if (!(p in demoFiles)) throw Error("Missing sample file");
      return demoFiles[p];
    case "file_save":
      demoFiles[p] = args.content;
      return;
    case "file_create":
      if (p in demoFiles || demoFolders.has(p)) throw Error("Already exists");
      if (args.dir) demoFolders.add(p);
      else demoFiles[p] = "";
      return;
    case "file_rename":
      if (p in demoFiles) {
        demoFiles[args.destination] = demoFiles[p];
        delete demoFiles[p];
        return;
      }
      throw Error("Folder rename requires native app");
    case "file_delete":
      delete demoFiles[p];
      return;
    case "workspace_files":
      return Object.keys(demoFiles);
    case "workspace_search":
      return Object.entries(demoFiles).flatMap(([path, s]) =>
        s
          .split("\n")
          .flatMap((text, i) =>
            text.toLowerCase().includes(args.query.toLowerCase())
              ? [{ path, line: i + 1, text }]
              : [],
          ),
      );
    case "git_status":
      return "## main\n M src/main.ts\n";
    case "git_diff":
      return demoFiles[p]?.replace("console.info", "console.log");
    default:
      throw Error("Available in native VEKT only");
  }
}
