# Run GraphiQL locally

The development app uses a local GraphQL.js 17 server with HTTP multipart delivery for `@defer` and `@stream` and WebSocket subscriptions.

1. From the repository root, install dependencies with Node.js 24 and pnpm.

   ```sh
   pnpm install --frozen-lockfile
   ```

2. Start GraphiQL and the test server.

   ```sh
   pnpm dev:graphiql
   ```

3. Open the Vite URL printed in the terminal, usually [http://localhost:5173](http://localhost:5173). The server listens on port 8080 and Vite proxies `/graphql` and `/subscriptions`.

If port 8080 is in use, set `GRAPHIQL_E2E_PORT` when you start the app.

```sh
GRAPHIQL_E2E_PORT=18792 pnpm dev:graphiql
```

## Inspect incremental payloads

Run this query and open **Stream** in the response pane.

```graphql
query IncrementalDemo {
  deferrable {
    normalString
    ... @defer(label: "slowField") {
      deferredString(delay: 2000)
    }
  }
  streamable(delay: 650) @stream(label: "greetings", initialCount: 3) {
    text
  }
}
```

Select the first payload to see the initial data and pending IDs. Later entries show subsequent items and the deferred field. Open **JSON** to see the merged result.

## Inspect subscription events

1. Run this subscription and open **Stream** after the first event arrives.

   ```graphql
   subscription SubscriptionDemo {
     message(delay: 2000)
   }
   ```

2. Select the first event and wait for the third event. The first event stays selected.
3. Stop the run, open another operation tab, and return to the subscription tab. Open **Stream** to inspect the retained events.

To try the same operations with the legacy Fetcher, open the app with `?legacyFetcher=true` and dismiss the upgrade banner.
