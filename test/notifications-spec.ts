import { describe, expect, it } from 'vitest'
import { notificationResponse } from '../src/notifications/notifications.service'

describe('in-site notification response', () => {
  it('serializes durable notification timestamps and preserves action metadata', () => {
    const result = notificationResponse({
      id: 'notification-1',
      type: 'INTERVIEW_RESELECTION_REQUIRED',
      title: '需要重新确认',
      body: '请选择新的面试时段',
      actionPath: '/recruitment/applications/application-1',
      metadata: { applicationId: 'application-1' },
      readAt: null,
      createdAt: new Date('2026-09-15T12:00:00.000Z'),
    })
    expect(result).toEqual(expect.objectContaining({
      id: 'notification-1',
      actionPath: '/recruitment/applications/application-1',
      metadata: { applicationId: 'application-1' },
      readAt: null,
      createdAt: '2026-09-15T12:00:00.000Z',
    }))
  })
})
