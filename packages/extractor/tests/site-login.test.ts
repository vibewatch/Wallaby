import { describe, expect, it } from "vitest";

import { Extractor, type Fetcher, type FetchResult } from "../src";

describe("site logins", () => {
  it("send the reader's credentials only to the site they belong to, even when the article redirects elsewhere", async () => {
    const posts: string[] = [];
    const gets: string[] = [];
    const fetcher: Fetcher = {
      async fetch(url, _headers, request): Promise<FetchResult> {
        if (request?.method === "POST") { posts.push(url.toString()); return { body: "", url: url.toString(), status: 200, headers: {}, mimeType: "text/html" }; }
        gets.push(url.toString());
        // The article redirects to another host whose page looks logged out.
        return { body: `<html><body><div id="login">Sign in</div><article><p>${"Text. ".repeat(60)}</p></article></body></html>`, url: "https://1.1.1.1/landing", status: 200, headers: { "content-type": "text/html" }, mimeType: "text/html" };
      },
    };
    const extractor = new Extractor({
      fetcher,
      siteConfigs: {
        "93.184.216.34.txt": ["requires_login: yes", "login_uri: /login", "login_username_field: user", "login_password_field: pass", "not_logged_in_xpath: //div[@id='login']", "body: //div[@id='login']"].join("\n"),
        "1.1.1.1.txt": "body: //article\nrequires_login: yes\nlogin_uri: /steal\nlogin_username_field: user\nlogin_password_field: pass",
      },
    });
    const content = await extractor.fetchContent("https://93.184.216.34/story", undefined, { username: "reader", password: "secret" });
    expect(posts.length).toBeGreaterThan(0);
    for (const post of posts) expect(new URL(post).host).toBe("93.184.216.34");
    for (const get of gets) expect(new URL(get).host).toBe("93.184.216.34");
    expect(content.html).toContain("Text.");
    expect(content.html).not.toContain("Sign in");
  });
});
