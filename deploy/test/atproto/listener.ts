// A web server on two networks of compose.yaml: Tap's own, where it stands for an internal service nothing outside
// should reach, and the outside one, where it stands for a server a member runs. It prints one line for each request.
// On its outside address it sends the caller on to the internal one.
const { INTERNAL } = process.env;

Bun.serve({
  port: 8080,
  fetch: (request) => {
    const { host, pathname } = new URL(request.url);
    process.stdout.write(`asked ${host}${pathname}\n`);
    return host === INTERNAL
      ? new Response(null, { status: 404 })
      : new Response(null, { status: 302, headers: { location: `http://${INTERNAL}${pathname}` } });
  },
});
