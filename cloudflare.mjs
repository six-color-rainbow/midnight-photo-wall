function independentRuntime(env) {
  return Object.create(env,{WALL_PHOTOS:{value:d1Photos(env.WALL_DB)}});
}
export default {
  async fetch(request,env,ctx) {
    return wallApplication.fetch(request,independentRuntime(env),ctx);
  },
  async scheduled(event,env,ctx) {
    return wallApplication.scheduled(event,independentRuntime(env),ctx);
  }
};
