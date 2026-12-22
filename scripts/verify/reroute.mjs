import net from "node:net";

/**
 * Preloaded into the hosted server: connections to the addresses in FORGE_VERIFY_REROUTE
 * go to 127.0.0.1 on the same port. Only the socket moves, so the app's own address
 * checks still see, and judge, the address it was given.
 */
const rerouted = new Set((process.env.FORGE_VERIFY_REROUTE ?? "").split(",").filter(Boolean));
const connect = net.connect;

net.connect = function (options, ...rest) {
  const target = rerouted.has(options?.host) ? { ...options, host: "127.0.0.1" } : options;
  return connect.call(this, target, ...rest);
};
