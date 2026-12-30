// Paperclip itself wakes only the owner of a parent task. These rules follow the org chart.
export function followRules(ctx) {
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

  // The alert passes through an outside service, so it says nothing about the company.
  ctx.events.on('approval.created', async () => {
    const url = (await ctx.config.get())?.pushUrl;
    if (!url) return;
    try {
      await ctx.http.fetch(url, { method: 'POST', body: 'Your company has a question for you.' });
    } catch (error) {
      ctx.logger.warn(`phone alert failed: ${error.message}`);
    }
  });
}
