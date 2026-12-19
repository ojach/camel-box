import { DurableObject } from "cloudflare:workers";
import worker, { Registry as RegistryImpl } from "./worker.js";

export default worker;

export class Registry extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.impl = new RegistryImpl(ctx, env);
  }

  fetch(request) {
    return this.impl.fetch(request);
  }
}