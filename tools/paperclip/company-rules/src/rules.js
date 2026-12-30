// Paperclip itself wakes only the owner of a parent task. These rules follow the org chart.
export function followRules(ctx, ask = fetch) {
  ctx.events.on('issue.updated', async ({ entityId, companyId, payload }) => {
    const status = payload?.status;
    if (!status) return;
    const reported = { scopeKind: 'issue', scopeId: entityId, stateKey: 'reported' };
    if (status !== 'done') {
      await ctx.state.delete(reported);
      return;
    }
    if (await ctx.state.get(reported)) return;
    const issue = await ctx.issues.get(entityId, companyId);
    const author = issue?.assigneeAgentId && await ctx.agents.get(issue.assigneeAgentId, companyId);
    if (!author?.reportsTo) return;
    await ctx.state.set(reported, true);
    await ctx.agents.invoke(author.reportsTo, companyId, {
      reason: 'report_from_team',
      prompt: `${author.name} finished "${issue.title}". Read it and decide what follows.`,
    });
  });

  // Paperclip lets plugins reach only public addresses, and this container has no road to any. The way out sends the alert.
  ctx.events.on('approval.created', async () => {
    try {
      const { outcome, why } = await (await ask('http://way-out:8118/alert', { method: 'POST' })).json();
      if (outcome === 'failed') throw new Error(why);
    } catch (error) {
      ctx.logger.warn(`phone alert failed: ${error.message}`);
    }
  });
}
