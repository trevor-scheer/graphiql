const deferQuery = /* GraphQL */ `
  query DeferredDetails {
    deferrable {
      normalString
      ... @defer(label: "details") {
        deferredString(delay: 1000)
      }
    }
  }
`;

function responseView(view: 'JSON' | 'Table' | 'Stream') {
  return cy.contains(
    '.graphiql-response-header .graphiql-segmented-control-option',
    new RegExp(`^${view}$`),
  );
}

function payload(sequence: number) {
  return cy.contains(
    '.graphiql-response-stream-entry',
    new RegExp(`^#${sequence}\\b`),
  );
}

function payloadJson() {
  return cy.get('.graphiql-response-stream-json');
}

function assertPayload(expected: unknown) {
  payloadJson().should(element => {
    expect(JSON.parse(element.text())).to.deep.equal(expected);
  });
}

describe('Stream response view', () => {
  it('keeps the initial GraphQL.js 17 payload separate from the merged result', () => {
    const initial = {
      data: { deferrable: { normalString: 'Nice' } },
      pending: [{ id: '0', path: ['deferrable'], label: 'details' }],
      hasNext: true,
    };
    const deferredString =
      'Oops, this took 1 seconds longer than I thought it would!';

    cy.visitGraphiQL({ query: deferQuery });
    cy.clickExecuteQuery();
    responseView('Stream').click();
    payload(1).click();
    assertPayload(initial);

    payload(2)
      .should('be.visible')
      .find('input')
      .invoke('attr', 'aria-label')
      .should('match', /^Payload 2, \+\d+(\.\d+)? (ms|s)$/);
    assertPayload(initial);
    payload(2).click();
    payloadJson().should(element => {
      const patch = JSON.parse(element.text());
      expect(patch.incremental).to.deep.equal([
        { id: '0', data: { deferredString } },
      ]);
    });

    responseView('Table').click();
    cy.get('.graphiql-response-table-empty').should('be.visible');
    responseView('JSON').click();
    cy.assertQueryResult({
      data: { deferrable: { normalString: 'Nice', deferredString } },
    });
  });

  it('shows path-based payloads and their errors after dismissing the legacy fetcher banner', () => {
    const initial = {
      data: { deferrable: { normalString: 'Nice' } },
      hasNext: true,
    };
    const patch = {
      incremental: [
        {
          path: ['deferrable'],
          data: { deferredString: null },
          errors: [{ message: 'Deferred resolver failed' }],
        },
      ],
      hasNext: false,
    };
    const parts = [initial, patch].map(
      part =>
        `\r\n--graphql\r\ncontent-type: application/json\r\n\r\n${JSON.stringify(part)}`,
    );

    cy.intercept('POST', '/graphql', request => {
      if (request.body.operationName === 'DeferredDetails') {
        request.reply({
          headers: { 'content-type': 'multipart/mixed; boundary=graphql' },
          body: `${parts.join('')}\r\n--graphql--\r\n`,
        });
      }
    });
    cy.visitGraphiQL({ query: deferQuery, legacyFetcher: 'true' });
    cy.get('button[aria-label="Dismiss banner"]').click();
    cy.clickExecuteQuery();
    responseView('Stream').click();
    cy.get('button[aria-label="Dismiss banner"]').should('not.exist');
    payload(1).click();
    assertPayload(initial);
    payload(2).click();
    assertPayload(patch);
  });

  it('keeps a keyboard-selected subscription event through later arrivals, Stop and tab changes', () => {
    const query = 'subscription Messages { message(delay: 1500) }';
    const firstEvent = { data: { message: 'Hi' } };

    cy.visitGraphiQL({ query });
    cy.clickExecuteQuery();
    responseView('Stream').click();
    payload(2)
      .find<HTMLInputElement>('input[type="radio"]')
      .then(input => input[0].focus());
    cy.realPress('ArrowUp');
    cy.focused().should('have.attr', 'type', 'radio').and('be.checked');
    assertPayload(firstEvent);

    payload(3).should('be.visible');
    assertPayload(firstEvent);
    cy.realPress('Tab');
    cy.focused().should('have.attr', 'aria-label', 'Payload 1 JSON');
    cy.get('button[aria-label="Stop operation"]').click();
    cy.get('.graphiql-tab-add').click();
    responseView('Stream').should('not.exist');

    cy.contains('.graphiql-tab-button', 'Messages').click();
    responseView('Stream').click();
    payload(3).click();
    assertPayload({ data: { message: 'Hola' } });
    payload(1).click();
    assertPayload(firstEvent);

    cy.setEditorValue('query Plain { __typename }');
    cy.clickExecuteQuery();
    responseView('Stream').should('not.exist');
    cy.assertQueryResult({ data: { __typename: 'Test' } });
  });
});
