import http from "node:http";
export type PinnedImageRequest = {
  action: "preview" | "apply";
  name: string;
  image: string;
  revision?: string;
  tag?: string;
};
export type PinnedImageClient = (request: PinnedImageRequest) => Promise<unknown>;

/** Only the configured private Unix socket; no caller-supplied paths or shell commands. */
export function pinnedImageClient(socketPath: string): PinnedImageClient {
  return (request) => new Promise((resolve, reject) => {
    const body = JSON.stringify(request);
    const req = http.request({socketPath,path:"/deploy",method:"POST",headers:{
      "Content-Type":"application/json","Content-Length":Buffer.byteLength(body)
    }}, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", chunk => {
        size += chunk.length;
        if (size > 65536) {res.destroy();reject(new Error("Host adapter response too large")); }
        else chunks.push(chunk);
      });
      res.on("error", ()=>reject(new Error("Host adapter response interrupted; inspect before retry")));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (res.statusCode !== 200 || !parsed.ok) reject(new Error("Host adapter rejected or failed the operation; inspect its private audit log before retry"));
          else resolve(parsed.result);
        } catch { reject(new Error("Invalid host adapter response; inspect before retry")); }
      });
    });
    req.on("error",()=>reject(new Error("Host adapter unavailable or operation interrupted; inspect before retry")));
    req.end(body);
  });
}
