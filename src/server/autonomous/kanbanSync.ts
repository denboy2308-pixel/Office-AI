import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentProfiles,
  autonomousCommands,
  autonomousTasks,
  projectTasks,
} from '../../db/schema.ts';
import type { AutonomousTaskStatus, TaskStatus } from '../../shared/types.ts';
import { broadcastToOrganization } from '../realtime.ts';

export function mapAutonomousStatusToKanban(status: AutonomousTaskStatus | string): TaskStatus {
  switch (status) {
    case 'ACCEPTED':
    case 'IN_PROGRESS':
      return 'Dikerjakan';
    case 'REVIEW':
    case 'NEEDS_APPROVAL':
      return 'Ditinjau';
    case 'COMPLETED':
      return 'Selesai';
    case 'PENDING':
    case 'ASSIGNED':
    case 'BLOCKED':
    case 'FAILED':
    case 'CANCELLED':
    default:
      return 'Baru';
  }
}

export function mapAutonomousPriorityToKanban(priority: string): 'Rendah' | 'Sedang' | 'Tinggi' {
  if (priority === 'Kritis' || priority === 'Tinggi') return 'Tinggi';
  if (priority === 'Rendah') return 'Rendah';
  return 'Sedang';
}

/**
 * Ensures the Kanban board (`project_tasks`) stays 100% synchronized with every
 * `autonomous_tasks` lifecycle transition (created, claimed, running, review,
 * completed, blocked, cancelled, or recovered after restart).
 */
export async function syncAutonomousTaskToKanban(autonomousTaskId: number) {
  const [task] = await db
    .select()
    .from(autonomousTasks)
    .where(eq(autonomousTasks.id, autonomousTaskId));
  if (!task) return null;

  const [cmd] = await db
    .select({ id: autonomousCommands.id, officeId: autonomousCommands.officeId, createdByName: autonomousCommands.createdByName })
    .from(autonomousCommands)
    .where(eq(autonomousCommands.id, task.commandId));
  if (!cmd) return null;

  const [agent] = task.assignedAgentId
    ? await db
        .select({ id: agentProfiles.id, name: agentProfiles.name, department: agentProfiles.department })
        .from(agentProfiles)
        .where(eq(agentProfiles.id, task.assignedAgentId))
    : [null];

  const kanbanStatus = mapAutonomousStatusToKanban(task.status);
  const kanbanPriority = mapAutonomousPriorityToKanban(task.priority);
  const statusTag =
    task.status === 'BLOCKED' || task.status === 'FAILED' || task.status === 'NEEDS_APPROVAL' || task.status === 'CANCELLED'
      ? `[${task.status}] `
      : '';
  const description = `${statusTag}${task.description}`.slice(0, 600);
  const dueDate = task.deadlineAt ? task.deadlineAt.toISOString().slice(0, 10) : null;
  const department = agent?.department ?? 'Lintas Divisi';

  const [existing] = await db
    .select()
    .from(projectTasks)
    .where(eq(projectTasks.autonomousTaskId, task.id))
    .limit(1);

  if (existing) {
    const [updated] = await db
      .update(projectTasks)
      .set({
        projectId: task.projectId,
        assignedAgentId: task.assignedAgentId,
        assigneeMemberId: task.assignedMemberId,
        title: task.title.slice(0, 140),
        description,
        department,
        status: kanbanStatus,
        priority: kanbanPriority,
        dueDate,
        updatedAt: new Date(),
      })
      .where(eq(projectTasks.id, existing.id))
      .returning();

    broadcastToOrganization(task.organizationId, {
      type: 'task:updated',
      payload: {
        taskId: updated.id,
        autonomousTaskId: task.id,
        autonomousStatus: task.status,
        status: updated.status,
      },
    });
    return updated;
  }

  const [created] = await db
    .insert(projectTasks)
    .values({
      organizationId: task.organizationId,
      officeId: cmd.officeId,
      projectId: task.projectId,
      autonomousTaskId: task.id,
      assignedAgentId: task.assignedAgentId,
      code: task.code,
      title: task.title.slice(0, 140),
      description,
      department,
      assigneeMemberId: task.assignedMemberId,
      status: kanbanStatus,
      priority: kanbanPriority,
      dueDate,
      createdByName: cmd.createdByName || 'AI Chief Coordinator',
    })
    .returning();

  broadcastToOrganization(task.organizationId, {
    type: 'task:updated',
    payload: {
      taskId: created.id,
      autonomousTaskId: task.id,
      autonomousStatus: task.status,
      status: created.status,
    },
  });
  return created;
}
