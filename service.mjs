// @ts-check
import node from "@prisma/composer/node";
import { compute } from "@prisma/composer-prisma-cloud";

export default compute({
  name: "attendance-system",
  deps: {},
  build: node({ module: import.meta.url, dir: "dist-server", entry: "index.js", dependencies: "external" }),
});
