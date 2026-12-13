import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  agentApprovals,
  agentPackets,
  agentProfiles,
  agentRuns,
  auditEvents,
  branches,
  channelMembers,
  channels,
  documents,
  issueTransitions,
  issues,
  jobRoles,
  knowledgeRecords,
  knowledgeRelations,
  knowledgeSources,
  knowledgeVersions,
  memberships,
  messages,
  offices,
  organizations,
  projectMembers,
  projectTransitions,
  projects,
  serverComponents,
} from '../db/schema.ts';

let seedPromise: Promise<{ organizationId: number; officeId: number; ownerMemberId: number }> | null =
  null;

function daysAgo(days: number, hoursOffset = 0): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000 - hoursOffset * 60 * 60 * 1000);
}

export async function ensureOrganizationSeeded(ownerUser: {
  id: number;
  email: string;
  displayName: string;
}): Promise<{ organizationId: number; officeId: number; ownerMemberId: number }> {
  const existingOrgs = await db.select().from(organizations).limit(1);
  if (existingOrgs.length > 0) {
    const org = existingOrgs[0];
    const [hq] = await db.select().from(offices).where(eq(offices.organizationId, org.id)).limit(1);
    const [ownerMem] = await db
      .select()
      .from(memberships)
      .where(eq(memberships.organizationId, org.id))
      .limit(1);
    return {
      organizationId: org.id,
      officeId: hq.id,
      ownerMemberId: ownerMem.id,
    };
  }

  if (seedPromise) return seedPromise;

  seedPromise = (async () => {
    const [org] = await db
      .insert(organizations)
      .values({
        name: 'Nusantara Karya Digital',
        industry: 'Teknologi & Operasional Korporasi',
        ownerEmail: ownerUser.email,
        retentionDays: 365,
        notifyApprovals: true,
        notifyCriticalIssues: true,
        notifyServiceIncidents: true,
        notifyKnowledgeReviews: true,
      })
      .returning();

    const [hq] = await db
      .insert(offices)
      .values({
        organizationId: org.id,
        code: 'OFC-PUSAT',
        name: 'Office Pusat Jakarta',
        city: 'Jakarta Selatan',
        country: 'Indonesia',
        address: 'Menara Karya Lantai 18, Jl. HR Rasuna Said Blok X-5, Jakarta Selatan',
        isHeadquarters: true,
      })
      .returning();

    const insertedRoles = await db
      .insert(jobRoles)
      .values([
        {
          organizationId: org.id,
          name: 'Owner & Direktur Utama',
          department: 'Eksekutif',
          accentColor: '#14B8A6',
          defaultSkillsJson: JSON.stringify([
            'Tata Kelola Perusahaan',
            'Keputusan Strategis',
            'Otorisasi Kebijakan',
            'Audit Pengetahuan',
          ]),
          responsibilities: 'Pemilik akses penuh organisasi, persetujuan strategis, dan kebijakan akses.',
        },
        {
          organizationId: org.id,
          name: 'Kepala HR & Kebijakan',
          department: 'HR',
          accentColor: '#38BDF8',
          defaultSkillsJson: JSON.stringify([
            'Kebijakan SDM',
            'Onboarding Karyawan',
            'Kepatuhan Ketenagakerjaan',
            'Pengembangan Kompetensi',
          ]),
          responsibilities: 'Mengelola kebijakan HR, prosedur onboarding, dan materi SDM resmi.',
        },
        {
          organizationId: org.id,
          name: 'Manajer Proyek Senior',
          department: 'Proyek',
          accentColor: '#F59E0B',
          defaultSkillsJson: JSON.stringify([
            'Perencanaan Proyek',
            'Mitigasi Hambatan',
            'Koordinasi Lintas Divisi',
            'Evaluasi Deliverable',
          ]),
          responsibilities: 'Memantau progres proyek, menangani eskalasi isu, dan menyusun laporan hasil.',
        },
        {
          organizationId: org.id,
          name: 'Lead Software Engineer',
          department: 'Teknologi',
          accentColor: '#818CF8',
          defaultSkillsJson: JSON.stringify([
            'Arsitektur Backend',
            'Integrasi ERP & API',
            'Keamanan Akses',
            'Pemulihan Insiden',
          ]),
          responsibilities: 'Merancang sistem internal, menyelesaikan isu teknis, dan menjaga keandalan.',
        },
        {
          organizationId: org.id,
          name: 'Koordinator Administrasi',
          department: 'Admin',
          accentColor: '#34D399',
          defaultSkillsJson: JSON.stringify([
            'Agenda & Notulen Rapat',
            'Koordinasi Dokumen',
            'Administrasi Operasional',
            'Arsip Legalitas',
          ]),
          responsibilities: 'Menyiapkan agenda, notulen rapat, koordinasi surat, dan pencatatan dokumen.',
        },
        {
          organizationId: org.id,
          name: 'Analis Operasional & Proses',
          department: 'Operasional',
          accentColor: '#F472B6',
          defaultSkillsJson: JSON.stringify([
            'Pemetaan SOP',
            'Analisis Alur Kerja',
            'Dokumentasi Pembelajaran',
            'Kontrol Mutu',
          ]),
          responsibilities: 'Mendokumentasikan SOP operasional dan mengevaluasi efektivitas penyelesaian isu.',
        },
      ])
      .returning();

    const [roleOwner, roleHr, rolePm, roleDev, roleAdmin, roleOps] = insertedRoles;

    const insertedMembers = await db
      .insert(memberships)
      .values([
        {
          organizationId: org.id,
          officeId: hq.id,
          userId: ownerUser.id,
          jobRoleId: roleOwner.id,
          fullName: ownerUser.displayName,
          email: ownerUser.email,
          isOwner: true,
          skillsJson: roleOwner.defaultSkillsJson,
          permissionsJson: JSON.stringify(['*']),
          officeZone: 'owner_hub',
          currentActivity: 'Meninjau ringkasan operasional & persetujuan di Dashboard Owner',
          avatarStyle: 'teal',
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          userId: null,
          jobRoleId: roleHr.id,
          fullName: 'Nadia Kusuma',
          email: 'nadia.kusuma@nusantarakarya.id',
          isOwner: false,
          skillsJson: JSON.stringify([
            'Kebijakan SDM',
            'Onboarding Karyawan',
            'Kepatuhan Ketenagakerjaan',
            'Resolusi Konflik Tim',
          ]),
          permissionsJson: JSON.stringify([
            'office:read',
            'projects:read',
            'issues:read',
            'documents:read',
            'documents:write',
            'chat:read',
            'chat:write',
            'agents:invoke_hr',
            'neural:read',
            'activity:read',
          ]),
          officeZone: 'hr_admin_zone',
          currentActivity: 'Menyusun pembaruan panduan onboarding Q2 bersama Agen HR',
          avatarStyle: 'sky',
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          userId: null,
          jobRoleId: rolePm.id,
          fullName: 'Budi Santoso',
          email: 'budi.santoso@nusantarakarya.id',
          isOwner: false,
          skillsJson: JSON.stringify([
            'Perencanaan Proyek',
            'Mitigasi Hambatan',
            'Koordinasi Lintas Divisi',
            'Manajemen Risiko',
          ]),
          permissionsJson: JSON.stringify([
            'office:read',
            'projects:read',
            'projects:write',
            'issues:read',
            'issues:write',
            'documents:read',
            'chat:read',
            'chat:write',
            'agents:invoke_project',
            'neural:read',
            'activity:read',
          ]),
          officeZone: 'project_zone',
          currentActivity: 'Memimpin sinkronisasi hambatan migrasi ERP bersama tim teknologi',
          avatarStyle: 'amber',
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          userId: null,
          jobRoleId: roleDev.id,
          fullName: 'Raka Pratama',
          email: 'raka.pratama@nusantarakarya.id',
          isOwner: false,
          skillsJson: JSON.stringify([
            'Arsitektur PostgreSQL',
            'Integrasi API',
            'Keamanan Akses',
            'Audit Sistem',
          ]),
          permissionsJson: JSON.stringify([
            'office:read',
            'projects:read',
            'issues:read',
            'issues:write',
            'documents:read',
            'chat:read',
            'chat:write',
            'agents:invoke_project',
            'neural:read',
            'server:read',
          ]),
          officeZone: 'tech_desk',
          currentActivity: 'Menguji patch isolasi izin akses proyek pada gateway API',
          avatarStyle: 'indigo',
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          userId: null,
          jobRoleId: roleAdmin.id,
          fullName: 'Siti Rahmawati',
          email: 'siti.rahmawati@nusantarakarya.id',
          isOwner: false,
          skillsJson: JSON.stringify([
            'Agenda & Notulen Rapat',
            'Koordinasi Dokumen',
            'Administrasi Operasional',
            'Jadwal Pimpinan',
          ]),
          permissionsJson: JSON.stringify([
            'office:read',
            'projects:read',
            'documents:read',
            'documents:write',
            'chat:read',
            'chat:write',
            'agents:invoke_admin',
            'activity:read',
          ]),
          officeZone: 'hr_admin_zone',
          currentActivity: 'Menyiapkan notulen rapat koordinasi Office Pusat',
          avatarStyle: 'emerald',
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          userId: null,
          jobRoleId: roleOps.id,
          fullName: 'Dimas Wijaya',
          email: 'dimas.wijaya@nusantarakarya.id',
          isOwner: false,
          skillsJson: JSON.stringify([
            'Pemetaan SOP',
            'Analisis Akar Masalah',
            'Kontrol Mutu',
            'Dokumentasi Pembelajaran',
          ]),
          permissionsJson: JSON.stringify([
            'office:read',
            'projects:read',
            'issues:read',
            'issues:write',
            'documents:read',
            'chat:read',
            'chat:write',
            'neural:read',
            'activity:read',
          ]),
          officeZone: 'meeting_room',
          currentActivity: 'Memverifikasi langkah pencegahan insiden rekonsiliasi data',
          avatarStyle: 'rose',
        },
      ])
      .returning();

    const [memOwner, memHr, memPm, memDev, memAdmin, memOps] = insertedMembers;

    // Seed Projects covering active (Berjalan, Terhambat, Ditinjau), Direncanakan, and Selesai
    const insertedProjects = await db
      .insert(projects)
      .values([
        {
          organizationId: org.id,
          officeId: hq.id,
          code: 'PRJ-001',
          name: 'Migrasi Sistem ERP & Ledger Pusat',
          summary:
            'Konsolidasi pencatatan keuangan, persetujuan pengadaan, dan audit izin pada satu basis PostgreSQL Office Pusat.',
          status: 'Terhambat',
          ownerMemberId: memPm.id,
          blockerNote:
            'Validasi pemetaan hak akses lintas divisi menunggu finalisasi skema otorisasi dokumen sensitif dari HR dan Teknologi.',
          outcomeSummary: null,
          departmentScope: 'Teknologi · Proyek · Operasional',
          targetDate: '2026-12-28',
          createdAt: daysAgo(24),
          updatedAt: daysAgo(1, 3),
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          code: 'PRJ-002',
          name: 'Pembaruan Portal Kebijakan & Onboarding HR',
          summary:
            'Standarisasi buku panduan karyawan, SOP cuti, dan jalur onboarding terstruktur bagi rekrutan Office Pusat.',
          status: 'Berjalan',
          ownerMemberId: memHr.id,
          blockerNote: null,
          outcomeSummary: null,
          departmentScope: 'HR · Admin',
          targetDate: '2027-01-15',
          createdAt: daysAgo(18),
          updatedAt: daysAgo(1, 6),
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          code: 'PRJ-003',
          name: 'Tata Kelola Arsip Notulen & Keputusan Resmi',
          summary:
            'Menghubungkan notulen rapat pimpinan ke sumber keputusan resmi di Neural Network agar mudah ditelusuri.',
          status: 'Ditinjau',
          ownerMemberId: memAdmin.id,
          blockerNote: null,
          outcomeSummary: null,
          departmentScope: 'Admin · Operasional',
          targetDate: '2026-12-20',
          createdAt: daysAgo(15),
          updatedAt: daysAgo(0, 5),
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          code: 'PRJ-004',
          name: 'Kesiapan Standar Operasional Cabang Surabaya',
          summary:
            'Penyusunan daftar persyaratan legal, struktur awal, dan SOP transisi sebelum operasional cabang diaktifkan pada fase berikutnya.',
          status: 'Direncanakan',
          ownerMemberId: memOps.id,
          blockerNote: null,
          outcomeSummary: null,
          departmentScope: 'Operasional · Admin',
          targetDate: '2027-02-10',
          createdAt: daysAgo(9),
          updatedAt: daysAgo(4),
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          code: 'PRJ-005',
          name: 'Audit Kontrol Akses Dokumen Internal Q4',
          summary:
            'Peninjauan menyeluruh izin baca/tulis dokumen lintas kanal dan penerapan prinsip deny-by-default.',
          status: 'Selesai',
          ownerMemberId: memDev.id,
          blockerNote: null,
          outcomeSummary:
            'Seluruh 14 kategori dokumen telah dikelompokkan berdasarkan tingkat akses dan diverifikasi tanpa kebocoran lintas divisi.',
          departmentScope: 'Teknologi · HR',
          targetDate: '2026-12-05',
          createdAt: daysAgo(29),
          updatedAt: daysAgo(7),
        },
      ])
      .returning();

    const [prjErp, prjHr, prjArchive, prjSurabaya, prjAudit] = insertedProjects;

    // Assign active project IDs to members for Live 2D/3D Office context
    await db
      .update(memberships)
      .set({ activeProjectId: prjHr.id })
      .where(eq(memberships.id, memHr.id));
    await db
      .update(memberships)
      .set({ activeProjectId: prjErp.id })
      .where(eq(memberships.id, memPm.id));
    await db
      .update(memberships)
      .set({ activeProjectId: prjErp.id })
      .where(eq(memberships.id, memDev.id));
    await db
      .update(memberships)
      .set({ activeProjectId: prjArchive.id })
      .where(eq(memberships.id, memAdmin.id));
    await db
      .update(memberships)
      .set({ activeProjectId: prjErp.id })
      .where(eq(memberships.id, memOps.id));

    await db.insert(projectMembers).values([
      {
        organizationId: org.id,
        projectId: prjErp.id,
        memberId: memPm.id,
        domainRole: 'Penanggung Jawab Proyek',
        authorityScope: 'Menentukan jadwal, mengelola hambatan, dan eskalasi keputusan ke Owner',
      },
      {
        organizationId: org.id,
        projectId: prjErp.id,
        memberId: memDev.id,
        domainRole: 'Arsitek & Implementasi Teknis',
        authorityScope: 'Skema database, API gateway, dan validasi keamanan akses',
      },
      {
        organizationId: org.id,
        projectId: prjErp.id,
        memberId: memOps.id,
        domainRole: 'Kontrol Mutu & SOP',
        authorityScope: 'Verifikasi alur rekonsiliasi dan dokumentasi pembelajaran operasional',
      },
      {
        organizationId: org.id,
        projectId: prjErp.id,
        memberId: memHr.id,
        domainRole: 'Konsultan Kebijakan Akses',
        authorityScope: 'Meninjau batas data sensitif SDM agar tidak terbaca lintas divisi',
      },
      {
        organizationId: org.id,
        projectId: prjHr.id,
        memberId: memHr.id,
        domainRole: 'Penanggung Jawab Kebijakan HR',
        authorityScope: 'Menyusun dan memperbarui materi kebijakan SDM resmi',
      },
      {
        organizationId: org.id,
        projectId: prjHr.id,
        memberId: memAdmin.id,
        domainRole: 'Administrasi & Distribusi',
        authorityScope: 'Menyusun agenda sosialisasi dan arsip dokumen onboarding',
      },
      {
        organizationId: org.id,
        projectId: prjArchive.id,
        memberId: memAdmin.id,
        domainRole: 'Koordinator Notulen',
        authorityScope: 'Mengumpulkan notulen rapat dan menyiapkan ringkasan keputusan',
      },
      {
        organizationId: org.id,
        projectId: prjArchive.id,
        memberId: memOps.id,
        domainRole: 'Peninjau Sumber Pengetahuan',
        authorityScope: 'Memastikan setiap keputusan tertaut ke dokumen sumber valid',
      },
    ]);

    await db.insert(projectTransitions).values([
      {
        organizationId: org.id,
        projectId: prjErp.id,
        fromStatus: 'Berjalan',
        toStatus: 'Terhambat',
        reason: 'Ditemukan ketidaksesuaian izin akses laporan gaji pada modul integrasi',
        blockerNote:
          'Validasi pemetaan hak akses lintas divisi menunggu finalisasi skema otorisasi dokumen sensitif dari HR dan Teknologi.',
        actorName: memPm.fullName,
        actorMemberId: memPm.id,
        createdAt: daysAgo(1, 3),
      },
      {
        organizationId: org.id,
        projectId: prjArchive.id,
        fromStatus: 'Berjalan',
        toStatus: 'Ditinjau',
        reason: 'Seluruh format notulen dan template tautan sumber sudah selesai diuji coba',
        actorName: memAdmin.fullName,
        actorMemberId: memAdmin.id,
        createdAt: daysAgo(0, 5),
      },
      {
        organizationId: org.id,
        projectId: prjAudit.id,
        fromStatus: 'Ditinjau',
        toStatus: 'Selesai',
        reason: 'Owner menyetujui hasil verifikasi audit kontrol akses dokumen Q4',
        outcomeSummary:
          'Seluruh 14 kategori dokumen telah dikelompokkan berdasarkan tingkat akses dan diverifikasi tanpa kebocoran lintas divisi.',
        actorName: memOwner.fullName,
        actorMemberId: memOwner.id,
        createdAt: daysAgo(7),
      },
    ]);

    // Seed Issues spanning all 6 statuses including Duplikat pointing to primary issue
    const insertedIssues = await db
      .insert(issues)
      .values([
        {
          organizationId: org.id,
          projectId: prjErp.id,
          code: 'ISU-101',
          title: 'Batas izin dokumen sensitif HR belum tersinkron pada modul impor ERP',
          description:
            'Saat pengujian impor data karyawan, dokumen kategori HR rahasia hampir ikut terindeks ke tampilan lintas divisi. Proses dihentikan dan menunggu aturan isolasi ketat.',
          severity: 'Kritis',
          status: 'Sedang ditangani',
          assigneeMemberId: memDev.id,
          reporterMemberId: memHr.id,
          createdAt: daysAgo(3),
          updatedAt: daysAgo(0, 8),
        },
        {
          organizationId: org.id,
          projectId: prjErp.id,
          code: 'ISU-102',
          title: 'Keterlambatan sinkronisasi status persetujuan pengadaan antar tabel',
          description:
            'Perubahan status persetujuan membutuhkan jeda lebih dari 8 detik sebelum muncul di ringkasan proyek.',
          severity: 'Tinggi',
          status: 'Menunggu',
          assigneeMemberId: memPm.id,
          reporterMemberId: memOps.id,
          createdAt: daysAgo(5),
          updatedAt: daysAgo(1, 2),
        },
        {
          organizationId: org.id,
          projectId: prjHr.id,
          code: 'ISU-103',
          title: 'Template surat penawaran kerja belum mencantumkan klausul privasi Office AI',
          description:
            'Perlu pembaruan klausul bahwa aktivitas kerja yang dicatat hanya pada sistem Office AI dan bukan perangkat pribadi.',
          severity: 'Sedang',
          status: 'Baru',
          assigneeMemberId: memHr.id,
          reporterMemberId: memAdmin.id,
          createdAt: daysAgo(2),
          updatedAt: daysAgo(2),
        },
        {
          organizationId: org.id,
          projectId: prjArchive.id,
          code: 'ISU-104',
          title: 'Format penomoran notulen rapat mingguan tidak seragam antar divisi',
          description:
            'Tiga divisi memakai format penanggalan berbeda sehingga pencarian sumber keputusan di Neural Network kurang akurat.',
          severity: 'Sedang',
          status: 'Terselesaikan',
          assigneeMemberId: memAdmin.id,
          reporterMemberId: memOps.id,
          resolutionSummary:
            'Standar penomoran NOT-YYYYMMDD-DIV diterapkan dan seluruh notulen 30 hari terakhir telah dinormalisasi.',
          createdAt: daysAgo(6),
          updatedAt: daysAgo(0, 12),
        },
        {
          organizationId: org.id,
          projectId: prjAudit.id,
          code: 'ISU-105',
          title: 'Kebocoran pratinjau lampiran antar kanal proyek pada cache lama',
          description:
            'Pengguna di luar anggota proyek sempat melihat judul lampiran dari cache ringkasan lama sebelum patch diterapkan.',
          severity: 'Kritis',
          status: 'Ditutup',
          assigneeMemberId: memDev.id,
          reporterMemberId: memOps.id,
          resolutionSummary:
            'Pengecekan izin dipindahkan penuh ke server pada setiap kueri daftar dokumen dan cache lintas peran dihapus.',
          createdAt: daysAgo(16),
          updatedAt: daysAgo(10),
        },
      ])
      .returning();

    const [isu101, isu102, isu103, isu104, isu105] = insertedIssues;

    // Duplicate issue pointing to isu101 (must NOT be double-counted in openIssues)
    await db.insert(issues).values({
      organizationId: org.id,
      projectId: prjErp.id,
      code: 'ISU-106',
      title: 'Laporan duplikat: izin data HR pada skrip migrasi ERP',
      description: 'Merujuk pada akar masalah yang sama dengan ISU-101.',
      severity: 'Sedang',
      status: 'Duplikat',
      assigneeMemberId: memDev.id,
      reporterMemberId: memPm.id,
      duplicateOfIssueId: isu101.id,
      createdAt: daysAgo(2),
      updatedAt: daysAgo(2),
    });

    await db.insert(issueTransitions).values([
      {
        organizationId: org.id,
        issueId: isu101.id,
        fromStatus: 'Baru',
        toStatus: 'Sedang ditangani',
        reason: 'Lead Engineer mengambil alih perbaikan filter izin berbasis klasifikasi dokumen.',
        actorName: memDev.fullName,
        actorMemberId: memDev.id,
        createdAt: daysAgo(2, 4),
      },
      {
        organizationId: org.id,
        issueId: isu104.id,
        fromStatus: 'Sedang ditangani',
        toStatus: 'Terselesaikan',
        reason: 'Template standar diterapkan dan diverifikasi oleh tim Admin.',
        actorName: memAdmin.fullName,
        actorMemberId: memAdmin.id,
        createdAt: daysAgo(0, 12),
      },
      {
        organizationId: org.id,
        issueId: isu105.id,
        fromStatus: 'Terselesaikan',
        toStatus: 'Ditutup',
        reason: 'Pengujian regresi lintas peran lulus 100% dan dikonfirmasi Owner.',
        actorName: memOwner.fullName,
        actorMemberId: memOwner.id,
        createdAt: daysAgo(10),
      },
    ]);

    // Seed Specialist AI Agents (HR, Proyek, Admin) — skills strictly separate from permissions
    const insertedAgents = await db
      .insert(agentProfiles)
      .values([
        {
          organizationId: org.id,
          jobRoleId: roleHr.id,
          code: 'AGT-HR',
          name: 'Agen HR',
          roleTitle: 'Agen Spesialis Kebijakan & Materi SDM',
          description:
            'Membantu menjawab kebijakan HR, prosedur onboarding, dan draf materi SDM dari dokumen HR yang diizinkan.',
          status: 'Aktif',
          skillsJson: JSON.stringify([
            'Ringkasan Kebijakan HR',
            'Panduan Onboarding',
            'Penyusunan Draf SOP SDM',
            'Pencarian Referensi Ketenagakerjaan',
          ]),
          dataPermissionsJson: JSON.stringify([
            'Dokumen kategori HR & Onboarding berizin',
            'Catatan Pengetahuan terverifikasi ruang lingkup HR',
          ]),
          actionPermissionsJson: JSON.stringify([
            'Menjawab pertanyaan kebijakan dengan sitasi sumber',
            'Menyiapkan draf paket koordinasi ke Agen Admin',
          ]),
          requiresOwnerApprovalForJson: JSON.stringify([
            'Perubahan resmi kebijakan perusahaan',
            'Distribusi pengumuman ke seluruh karyawan',
          ]),
          officeZone: 'hr_admin_zone',
          currentActivity: 'Menjawab rujukan kebijakan onboarding dari sumber HR resmi',
        },
        {
          organizationId: org.id,
          jobRoleId: rolePm.id,
          code: 'AGT-PRJ',
          name: 'Agen Proyek',
          roleTitle: 'Agen Spesialis Status, Isu & Tindak Lanjut Proyek',
          description:
            'Menyusun ringkasan status proyek, memetakan isu terbuka, menelusuri keputusan terdahulu, dan menyiapkan tindak lanjut proyek.',
          status: 'Aktif',
          skillsJson: JSON.stringify([
            'Ringkasan Progres Proyek',
            'Analisis Hambatan & Isu',
            'Sintesis Keputusan Proyek',
            'Penyusunan Draf Pembelajaran',
          ]),
          dataPermissionsJson: JSON.stringify([
            'Proyek & isu sesuai ruang lingkup pemanggil',
            'Dokumen proyek & catatan pembelajaran terverifikasi',
          ]),
          actionPermissionsJson: JSON.stringify([
            'Merangkum status & hambatan proyek dengan sitasi',
            'Mengusulkan relasi pengetahuan berlabel Usulan AI',
          ]),
          requiresOwnerApprovalForJson: JSON.stringify([
            'Perubahan target jadwal proyek strategis',
            'Pengiriman paket eskalasi lintas agen ke Agen HR/Admin',
          ]),
          officeZone: 'project_zone',
          currentActivity: 'Memetakan ketergantungan isu kritis pada proyek Migrasi ERP',
        },
        {
          organizationId: org.id,
          jobRoleId: roleAdmin.id,
          code: 'AGT-ADM',
          name: 'Agen Admin',
          roleTitle: 'Agen Spesialis Agenda, Notulen & Koordinasi Administrasi',
          description:
            'Menyusun agenda rapat, merapikan notulen, draf surat administrasi, dan koordinasi arsip dokumen Office Pusat.',
          status: 'Aktif',
          skillsJson: JSON.stringify([
            'Penyusunan Agenda Rapat',
            'Ringkasan Notulen Terstruktur',
            'Draf Administrasi & Surat',
            'Katalogisasi Arsip Dokumen',
          ]),
          dataPermissionsJson: JSON.stringify([
            'Dokumen kategori Administrasi & Notulen berizin',
            'Jadwal target proyek & keputusan arsip terverifikasi',
          ]),
          actionPermissionsJson: JSON.stringify([
            'Membuat draf notulen & agenda rapat',
            'Menyiapkan paket arsip untuk tinjauan Owner',
          ]),
          requiresOwnerApprovalForJson: JSON.stringify([
            'Penerbitan surat resmi atas nama perusahaan',
            'Perubahan kebijakan retensi arsip',
          ]),
          officeZone: 'ai_station',
          currentActivity: 'Menyusun ringkasan notulen rapat koordinasi Office Pusat',
        },
      ])
      .returning();

    const [agentHr, agentPrj, agentAdm] = insertedAgents;

    // Seed Documents with explicit access levels
    const insertedDocs = await db
      .insert(documents)
      .values([
        {
          organizationId: org.id,
          officeId: hq.id,
          projectId: prjHr.id,
          code: 'DOK-HR-01',
          title: 'Pedoman Kebijakan SDM & Privasi Kerja Office AI',
          category: 'HR',
          summary:
            'Aturan resmi cuti, jam kerja hibrida, dan batasan privasi bahwa pencatatan sistem hanya mencakup aktivitas kerja di Office AI.',
          contentText:
            'Pasal 4: Office AI hanya merekam peristiwa kerja yang berlangsung di dalam platform atau integrasi yang disetujui. Percakapan pribadi, perangkat pribadi, dan data sensitif karyawan tidak otomatis dikumpulkan ke Neural Network. Tidak ada skor atau pemeringkatan produktivitas karyawan.',
          ownerMemberId: memHr.id,
          accessLevel: 'office_pusat',
          allowedDepartmentsJson: JSON.stringify(['Eksekutif', 'HR', 'Proyek', 'Teknologi', 'Admin', 'Operasional']),
          versionLabel: 'v2.1',
          createdAt: daysAgo(21),
          updatedAt: daysAgo(4),
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          projectId: prjErp.id,
          code: 'DOK-PRJ-02',
          title: 'Spesifikasi Arsitektur Migrasi ERP & Kontrol Izin',
          category: 'Proyek',
          summary:
            'Dokumen teknis pemisahan hak akses tabel proyek, dokumen, dan validasi otorisasi server untuk proyek Migrasi ERP.',
          contentText:
            'Setiap permintaan baca/tulis pada modul ERP wajib memeriksa izin pemanggil di backend dengan prinsip deny-by-default. Dokumen kategori HR rahasia tidak boleh dimuat oleh akun di luar divisi HR tanpa izin eksplisit Owner.',
          ownerMemberId: memDev.id,
          accessLevel: 'project_members',
          allowedDepartmentsJson: JSON.stringify(['Eksekutif', 'Proyek', 'Teknologi', 'Operasional']),
          versionLabel: 'v1.4',
          createdAt: daysAgo(19),
          updatedAt: daysAgo(1),
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          projectId: prjArchive.id,
          code: 'DOK-ADM-03',
          title: 'Standar Notulen Rapat & Penomoran Keputusan Resmi',
          category: 'Administrasi',
          summary:
            'Format baku penomoran notulen NOT-YYYYMMDD-DIV dan syarat pencantuman sumber eksplisit sebelum masuk Neural Network.',
          contentText:
            'Setiap notulen rapat koordinasi harus memuat daftar hadir, agenda, keputusan yang disepakati, pemilik tindak lanjut, serta referensi dokumen terkait. Keputusan resmi tidak boleh masuk Neural Network tanpa tautan notulen sumber.',
          ownerMemberId: memAdmin.id,
          accessLevel: 'office_pusat',
          allowedDepartmentsJson: JSON.stringify(['Eksekutif', 'Admin', 'Operasional', 'Proyek']),
          versionLabel: 'v1.2',
          createdAt: daysAgo(12),
          updatedAt: daysAgo(1),
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          projectId: null,
          code: 'DOK-HR-04',
          title: 'Matriks Struktur Kompensasi & Evaluasi Internal (Terbatas HR & Owner)',
          category: 'HR Sensitif',
          summary:
            'Dokumen terbatas khusus Owner dan Kepala HR berisi rentang kompensasi jabatan Office Pusat.',
          contentText:
            'Dokumen terbatas ini hanya dapat diakses oleh Owner dan Kepala HR. Agen AI di luar izin eksplisit tidak diperbolehkan membaca atau meringkas isi dokumen ini.',
          ownerMemberId: memOwner.id,
          accessLevel: 'department',
          allowedDepartmentsJson: JSON.stringify(['Eksekutif', 'HR']),
          versionLabel: 'v1.0',
          createdAt: daysAgo(14),
          updatedAt: daysAgo(14),
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          projectId: prjSurabaya.id,
          code: 'DOK-OPS-05',
          title: 'Rencana Tahap Awal Pencatatan Cabang Surabaya',
          category: 'Operasional',
          summary:
            'Kajian lokasi, persyaratan legalitas dasar, dan daftar kesiapan sebelum aktivasi operasional cabang pada tahap berikutnya.',
          contentText:
            'Cabang Surabaya saat ini berstatus Direncanakan. Fokus tahap pertama adalah pencatatan data organisasi dan penunjukan penanggung jawab persiapan, tanpa aktivasi kanal operasional cabang.',
          ownerMemberId: memOps.id,
          accessLevel: 'office_pusat',
          allowedDepartmentsJson: JSON.stringify(['Eksekutif', 'Operasional', 'Admin']),
          versionLabel: 'v1.0',
          createdAt: daysAgo(8),
          updatedAt: daysAgo(5),
        },
      ])
      .returning();

    const [docHrPolicy, docErpSpec, docNotulenStd, docHrSalary, docSurabaya] = insertedDocs;

    // Seed Channels (Live Chat Grup) & Members
    const insertedChannels = await db
      .insert(channels)
      .values([
        {
          organizationId: org.id,
          officeId: hq.id,
          slug: 'umum-office-pusat',
          name: 'Umum Office Pusat',
          channelType: 'general',
          projectId: null,
          department: 'Office Pusat',
          description:
            'Ruang koordinasi resmi seluruh karyawan Office Pusat untuk pengumuman kerja, sinkronisasi harian, dan kolaborasi lintas bidang.',
          isPrivate: false,
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          slug: 'proyek-migrasi-erp',
          name: 'Proyek: Migrasi ERP & Ledger',
          channelType: 'project',
          projectId: prjErp.id,
          department: 'Proyek',
          description:
            'Koordinasi lintas bidang (PM, Teknologi, Operasional, HR) untuk proyek PRJ-001 beserta penanganan isu kritis.',
          isPrivate: false,
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          slug: 'proyek-portal-hr',
          name: 'Proyek: Portal Kebijakan HR',
          channelType: 'project',
          projectId: prjHr.id,
          department: 'HR',
          description:
            'Kolaborasi penyusunan buku panduan SDM, klausul privasi Office AI, dan alur onboarding.',
          isPrivate: false,
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          slug: 'proyek-arsip-notulen',
          name: 'Proyek: Tata Kelola Notulen',
          channelType: 'project',
          projectId: prjArchive.id,
          department: 'Admin',
          description:
            'Sinkronisasi standar penomoran notulen dan tautan keputusan menuju Neural Network.',
          isPrivate: false,
        },
        {
          organizationId: org.id,
          officeId: hq.id,
          slug: 'bidang-hr-terbatas',
          name: 'Bidang HR (Terbatas)',
          channelType: 'department',
          projectId: null,
          department: 'HR',
          description:
            'Kanal khusus Owner dan HR untuk pembahasan kebijakan SDM sensitif. Pesan tidak otomatis masuk Neural Network.',
          isPrivate: true,
        },
      ])
      .returning();

    const [chGeneral, chErp, chHrPrj, chArchive, chHrDept] = insertedChannels;

    // Channel memberships (deny-by-default for private/project channels)
    const chMemberValues: Array<{
      organizationId: number;
      channelId: number;
      memberId: number;
      canWrite: boolean;
    }> = [];
    for (const m of insertedMembers) {
      chMemberValues.push({ organizationId: org.id, channelId: chGeneral.id, memberId: m.id, canWrite: true });
    }
    for (const m of [memOwner, memPm, memDev, memOps, memHr]) {
      chMemberValues.push({ organizationId: org.id, channelId: chErp.id, memberId: m.id, canWrite: true });
    }
    for (const m of [memOwner, memHr, memAdmin]) {
      chMemberValues.push({ organizationId: org.id, channelId: chHrPrj.id, memberId: m.id, canWrite: true });
    }
    for (const m of [memOwner, memAdmin, memOps, memPm]) {
      chMemberValues.push({ organizationId: org.id, channelId: chArchive.id, memberId: m.id, canWrite: true });
    }
    for (const m of [memOwner, memHr]) {
      chMemberValues.push({ organizationId: org.id, channelId: chHrDept.id, memberId: m.id, canWrite: true });
    }
    await db.insert(channelMembers).values(chMemberValues);

    // Seed initial Live Chat Grup messages
    await db.insert(messages).values([
      {
        organizationId: org.id,
        channelId: chGeneral.id,
        senderMemberId: memPm.id,
        senderName: memPm.fullName,
        senderRoleLabel: 'Manajer Proyek Senior · Proyek',
        content:
          'Selamat pagi tim Office Pusat. Mohon seluruh perubahan status proyek hari ini menyertakan alasan transisi yang jelas agar kronologi aktivitas dan tinjauan Owner tetap akurat.',
        createdAt: daysAgo(1, 5),
      },
      {
        organizationId: org.id,
        channelId: chGeneral.id,
        senderMemberId: memAdmin.id,
        senderName: memAdmin.fullName,
        senderRoleLabel: 'Koordinator Administrasi · Admin',
        content:
          'Siap Pak Budi. Standar penomoran notulen NOT-YYYYMMDD-DIV sudah resmi berlaku mulai minggu ini (DOK-ADM-03).',
        createdAt: daysAgo(1, 4),
      },
      {
        organizationId: org.id,
        channelId: chErp.id,
        senderMemberId: memPm.id,
        senderName: memPm.fullName,
        senderRoleLabel: 'Manajer Proyek Senior · Proyek',
        content:
          'Status PRJ-001 saya tandai Terhambat sementara karena ISU-101 terkait pemisahan izin dokumen HR sensitif pada jalur impor ERP. @Raka dan @Nadia mohon sinkronisasi batas akses hari ini.',
        createdAt: daysAgo(1, 2),
      },
      {
        organizationId: org.id,
        channelId: chErp.id,
        senderMemberId: memDev.id,
        senderName: memDev.fullName,
        senderRoleLabel: 'Lead Software Engineer · Teknologi',
        content:
          'Patch filter deny-by-default di endpoint impor sudah selesai 80%. Saya pastikan dokumen dengan access_level department hanya lolos jika divisi pemanggil sesuai daftar izin.',
        createdAt: daysAgo(0, 18),
      },
      {
        organizationId: org.id,
        channelId: chErp.id,
        senderAgentId: agentPrj.id,
        senderName: agentPrj.name,
        senderRoleLabel: 'Agen AI Spesialis · Proyek',
        content:
          'Ringkasan keterkaitan proyek PRJ-001: terdapat 2 isu terbuka (ISU-101 Kritis, ISU-102 Tinggi; ISU-106 ditandai Duplikat). Berdasarkan pembelajaran LRN-001 dari audit Q4, validasi otorisasi wajib dijalankan di server sebelum cache ringkasan dibangun.',
        citationsJson: JSON.stringify([
          { sourceType: 'document', sourceId: docErpSpec.id, title: docErpSpec.title, code: docErpSpec.code },
          { sourceType: 'issue', sourceId: isu101.id, title: isu101.title, code: isu101.code },
        ]),
        createdAt: daysAgo(0, 14),
      },
      {
        organizationId: org.id,
        channelId: chHrPrj.id,
        senderMemberId: memHr.id,
        senderName: memHr.fullName,
        senderRoleLabel: 'Kepala HR & Kebijakan · HR',
        content:
          'Bu Siti, tolong bantu jadwalkan tinjauan klausul privasi Office AI pada DOK-HR-01 bersama Owner sebelum dokumen onboarding versi v2.2 diterbitkan.',
        createdAt: daysAgo(0, 10),
      },
      {
        organizationId: org.id,
        channelId: chHrDept.id,
        senderMemberId: memHr.id,
        senderName: memHr.fullName,
        senderRoleLabel: 'Kepala HR & Kebijakan · HR',
        content:
          'Catatan sensitif peninjauan rentang kompensasi tahunan telah diperbarui di DOK-HR-04. Pesan ini ditandai privat/sensitif dan tidak masuk indeks Neural Network.',
        isPrivate: true,
        isSensitive: true,
        createdAt: daysAgo(2, 1),
      },
    ]);

    // Seed Knowledge Records (Projects, Issues, Decisions, Documents, Procedures, Learnings + Pending Drafts)
    const insertedKnowledge = await db
      .insert(knowledgeRecords)
      .values([
        {
          organizationId: org.id,
          code: 'LRN-001',
          nodeType: 'learning',
          title: 'Isolasi Otorisasi Server Sebelum Cache Ringkasan Dokumen',
          summary:
            'Pencegahan kebocoran judul lampiran lintas divisi dengan memindahkan filter izin ke kueri server setiap permintaan.',
          problemText:
            'Ringkasan cache bersama sempat menampilkan metadata dokumen dari proyek lain kepada anggota non-proyek.',
          causeText:
            'Kunci cache tidak menyertakan identitas peran dan ruang lingkup izin pemanggil.',
          stepsText:
            'Memindahkan seluruh pemeriksaan akses ke middleware server deny-by-default dan menghapus cache lintas peran.',
          resultText:
            'Uji kebocoran lintas proyek & kanal pada Audit Q4 lulus penuh tanpa anomali.',
          preventionText:
            'Setiap fitur daftar atau pencarian baru wajib memakai helper filter izin server dan lolos uji peran terbatas sebelum rilis.',
          ownerMemberId: memDev.id,
          accessScope: 'office_pusat',
          projectId: prjAudit.id,
          sourceIssueId: isu105.id,
          verificationStatus: 'verified',
          versionNumber: 2,
          approvedByName: memOwner.fullName,
          approvedAt: daysAgo(8),
          createdAt: daysAgo(10),
          updatedAt: daysAgo(6),
        },
        {
          organizationId: org.id,
          code: 'DEC-002',
          nodeType: 'decision',
          title: 'Keputusan Pemisahan Skills Jabatan dan Izin Data Agen AI',
          summary:
            'Menetapkan bahwa pemberian skills kepada Agen HR, Proyek, atau Admin tidak otomatis membuka akses data atau hak eksekusi tindakan.',
          problemText: 'Risiko perluasan akses tidak sengaja saat fungsi agen ditambah.',
          causeText: 'Penggabungan kapabilitas peran dengan hak akses data.',
          stepsText:
            'Memisahkan konfigurasi agent_skills dan agent_permissions serta mewajibkan persetujuan Owner untuk tindakan berdampak.',
          resultText: 'Seluruh agen tahap awal berjalan dengan kontrol izin terukur dan teraudit.',
          preventionText: 'Setiap usulan agen tahap lanjutan wajib disetujui Owner beserta matriks izinnya.',
          ownerMemberId: memOwner.id,
          accessScope: 'office_pusat',
          projectId: prjAudit.id,
          verificationStatus: 'verified',
          versionNumber: 1,
          approvedByName: memOwner.fullName,
          approvedAt: daysAgo(12),
          createdAt: daysAgo(13),
          updatedAt: daysAgo(12),
        },
        {
          organizationId: org.id,
          code: 'PRC-003',
          nodeType: 'procedure',
          title: 'Prosedur Penomoran Notulen & Tautan Sumber Keputusan',
          summary:
            'Standar penomoran NOT-YYYYMMDD-DIV dan keharusan referensi eksplisit untuk setiap catatan keputusan.',
          ownerMemberId: memAdmin.id,
          accessScope: 'office_pusat',
          projectId: prjArchive.id,
          verificationStatus: 'verified',
          versionNumber: 1,
          approvedByName: memOwner.fullName,
          approvedAt: daysAgo(4),
          createdAt: daysAgo(5),
          updatedAt: daysAgo(4),
        },
        {
          organizationId: org.id,
          code: 'DOC-004',
          nodeType: 'document',
          title: 'Kebijakan Privasi Aktivitas Kerja Office AI (DOK-HR-01)',
          summary:
            'Batasan resmi pencatatan aktivitas kerja pada platform Office AI dan larangan pemeringkatan karyawan.',
          ownerMemberId: memHr.id,
          accessScope: 'office_pusat',
          projectId: prjHr.id,
          verificationStatus: 'verified',
          versionNumber: 1,
          approvedByName: memOwner.fullName,
          approvedAt: daysAgo(15),
          createdAt: daysAgo(16),
          updatedAt: daysAgo(15),
        },
        {
          organizationId: org.id,
          code: 'PRJ-N05',
          nodeType: 'project',
          title: 'Migrasi Sistem ERP & Ledger Pusat (PRJ-001)',
          summary:
            'Node proyek aktif dengan ketergantungan utama pada isolasi hak akses lintas divisi dan keandalan persetujuan.',
          ownerMemberId: memPm.id,
          accessScope: 'project_scoped',
          projectId: prjErp.id,
          verificationStatus: 'verified',
          versionNumber: 1,
          approvedByName: memOwner.fullName,
          approvedAt: daysAgo(18),
          createdAt: daysAgo(19),
          updatedAt: daysAgo(1),
        },
        {
          organizationId: org.id,
          code: 'ISU-N06',
          nodeType: 'issue',
          title: 'Isu Kritis: Sinkronisasi Izin Dokumen HR pada Impor ERP (ISU-101)',
          summary:
            'Hambatan aktif pada PRJ-001 yang sedang ditangani Lead Engineer bersama Kepala HR.',
          ownerMemberId: memDev.id,
          accessScope: 'project_scoped',
          projectId: prjErp.id,
          sourceIssueId: isu101.id,
          verificationStatus: 'verified',
          versionNumber: 1,
          approvedByName: memOwner.fullName,
          approvedAt: daysAgo(2),
          createdAt: daysAgo(3),
          updatedAt: daysAgo(1),
        },
        {
          organizationId: org.id,
          code: 'LRN-DRAFT-07',
          nodeType: 'learning',
          title: 'Draf Pembelajaran: Penyeragaman Penomoran Notulen Lintas Divisi',
          summary:
            'Draf otomatis dari penyelesaian ISU-104 agar pencarian sumber keputusan di Neural Network selalu konsisten.',
          problemText: 'Format penanggalan notulen berbeda di tiga divisi sehingga mempersulit penelusuran.',
          causeText: 'Belum adanya validasi format baku sebelum unggah arsip notulen.',
          stepsText: 'Menerapkan format NOT-YYYYMMDD-DIV dan menormalisasi seluruh arsip 30 hari terakhir.',
          resultText: 'Seluruh notulen terbaru kini terindeks dengan kode seragam dan mudah ditautkan.',
          preventionText: 'Gunakan formulir arsip standar dan pemeriksaan singkat oleh Koordinator Admin tiap Jumat.',
          ownerMemberId: memAdmin.id,
          accessScope: 'office_pusat',
          projectId: prjArchive.id,
          sourceIssueId: isu104.id,
          verificationStatus: 'draft',
          versionNumber: 1,
          createdAt: daysAgo(0, 11),
          updatedAt: daysAgo(0, 11),
        },
      ])
      .returning();

    const [kLrn1, kDec2, kPrc3, kDoc4, kPrj5, kIsu6, kDraft7] = insertedKnowledge;

    await db.insert(knowledgeSources).values([
      {
        organizationId: org.id,
        knowledgeId: kLrn1.id,
        sourceType: 'issue',
        sourceRefId: isu105.id,
        sourceTitle: 'ISU-105: Kebocoran pratinjau lampiran antar kanal proyek',
        sourceDetail: 'Laporan penyelesaian dan uji regresi Audit Akses Q4',
      },
      {
        organizationId: org.id,
        knowledgeId: kLrn1.id,
        sourceType: 'document',
        sourceRefId: docErpSpec.id,
        sourceTitle: 'DOK-PRJ-02: Spesifikasi Arsitektur Migrasi ERP & Kontrol Izin',
        sourceDetail: 'Bagian 3: Aturan Deny-by-Default pada Kueri Server',
      },
      {
        organizationId: org.id,
        knowledgeId: kDec2.id,
        sourceType: 'document',
        sourceRefId: docHrPolicy.id,
        sourceTitle: 'DOK-HR-01: Pedoman Kebijakan SDM & Privasi Kerja Office AI',
        sourceDetail: 'Ketentuan Tata Kelola Agen AI Tahap Pertama',
      },
      {
        organizationId: org.id,
        knowledgeId: kPrc3.id,
        sourceType: 'document',
        sourceRefId: docNotulenStd.id,
        sourceTitle: 'DOK-ADM-03: Standar Notulen Rapat & Penomoran Keputusan Resmi',
        sourceDetail: 'Versi v1.2 disahkan di Office Pusat',
      },
      {
        organizationId: org.id,
        knowledgeId: kDoc4.id,
        sourceType: 'document',
        sourceRefId: docHrPolicy.id,
        sourceTitle: 'DOK-HR-01: Pedoman Kebijakan SDM & Privasi Kerja Office AI',
        sourceDetail: 'Dokumen Induk HR v2.1',
      },
      {
        organizationId: org.id,
        knowledgeId: kPrj5.id,
        sourceType: 'project',
        sourceRefId: prjErp.id,
        sourceTitle: 'PRJ-001: Migrasi Sistem ERP & Ledger Pusat',
        sourceDetail: 'Catatan proyek aktif Office Pusat',
      },
      {
        organizationId: org.id,
        knowledgeId: kIsu6.id,
        sourceType: 'issue',
        sourceRefId: isu101.id,
        sourceTitle: 'ISU-101: Batas izin dokumen sensitif HR pada impor ERP',
        sourceDetail: 'Catatan isu kritis dengan eskalasi ke Lead Engineer',
      },
      {
        organizationId: org.id,
        knowledgeId: kDraft7.id,
        sourceType: 'issue',
        sourceRefId: isu104.id,
        sourceTitle: 'ISU-104: Format penomoran notulen rapat mingguan tidak seragam',
        sourceDetail: 'Ringkasan penyelesaian oleh Koordinator Administrasi',
      },
    ]);

    await db.insert(knowledgeVersions).values([
      {
        organizationId: org.id,
        knowledgeId: kLrn1.id,
        versionNumber: 1,
        title: 'Isolasi Cache Lampiran Lintas Proyek',
        summary: 'Versi awal pasca penutupan ISU-105 fokus pada penghapusan cache lintas kanal.',
        correctionReason: 'Pengesahan awal dari hasil audit Q4',
        editorName: memDev.fullName,
        createdAt: daysAgo(10),
      },
      {
        organizationId: org.id,
        knowledgeId: kLrn1.id,
        versionNumber: 2,
        title: kLrn1.title,
        summary: kLrn1.summary,
        correctionReason:
          'Diperluas mencakup seluruh kueri pencarian & daftar dokumen sesuai rekomendasi tinjauan Owner.',
        editorName: memOwner.fullName,
        createdAt: daysAgo(6),
      },
    ]);

    // Seed Typed, Directed, Source-Backed Knowledge Relations (Verified + AI Proposed + Revoked history)
    await db.insert(knowledgeRelations).values([
      {
        organizationId: org.id,
        fromType: 'member',
        fromId: memPm.id,
        fromLabel: memPm.fullName,
        relationType: 'terlibat dalam',
        toType: 'knowledge',
        toId: kPrj5.id,
        toLabel: kPrj5.title,
        sourceTitle: 'Penugasan Proyek PRJ-001',
        sourceRef: 'PRJ-001',
        createdByName: memOwner.fullName,
        verificationStatus: 'verified',
        accessScope: 'office_pusat',
        createdAt: daysAgo(18),
      },
      {
        organizationId: org.id,
        fromType: 'member',
        fromId: memDev.id,
        fromLabel: memDev.fullName,
        relationType: 'menangani',
        toType: 'knowledge',
        toId: kIsu6.id,
        toLabel: kIsu6.title,
        sourceTitle: 'Transisi Isu ISU-101',
        sourceRef: 'ISU-101',
        createdByName: memPm.fullName,
        verificationStatus: 'verified',
        accessScope: 'project_scoped',
        createdAt: daysAgo(3),
      },
      {
        organizationId: org.id,
        fromType: 'knowledge',
        fromId: kIsu6.id,
        fromLabel: kIsu6.title,
        relationType: 'terjadi pada',
        toType: 'knowledge',
        toId: kPrj5.id,
        toLabel: kPrj5.title,
        sourceTitle: 'Catatan Isu ISU-101 pada PRJ-001',
        sourceRef: 'ISU-101',
        createdByName: memHr.fullName,
        verificationStatus: 'verified',
        accessScope: 'project_scoped',
        createdAt: daysAgo(3),
      },
      {
        organizationId: org.id,
        fromType: 'knowledge',
        fromId: kLrn1.id,
        fromLabel: kLrn1.title,
        relationType: 'mencegah isu serupa',
        toType: 'knowledge',
        toId: kIsu6.id,
        toLabel: kIsu6.title,
        sourceTitle: 'Referensi Audit Q4 & ISU-105',
        sourceRef: 'LRN-001',
        createdByName: memOwner.fullName,
        verificationStatus: 'verified',
        accessScope: 'office_pusat',
        createdAt: daysAgo(2),
      },
      {
        organizationId: org.id,
        fromType: 'agent',
        fromId: agentHr.id,
        fromLabel: agentHr.name,
        relationType: 'menggunakan',
        toType: 'knowledge',
        toId: kDoc4.id,
        toLabel: kDoc4.title,
        sourceTitle: 'Izin Sumber Agen HR pada DOK-HR-01',
        sourceRef: 'DOK-HR-01',
        createdByName: memOwner.fullName,
        verificationStatus: 'verified',
        accessScope: 'office_pusat',
        createdAt: daysAgo(14),
      },
      {
        organizationId: org.id,
        fromType: 'agent',
        fromId: agentPrj.id,
        fromLabel: agentPrj.name,
        relationType: 'memantau',
        toType: 'knowledge',
        toId: kPrj5.id,
        toLabel: kPrj5.title,
        sourceTitle: 'Ruang Lingkup Agen Proyek pada PRJ-001',
        sourceRef: 'PRJ-001',
        createdByName: memOwner.fullName,
        verificationStatus: 'verified',
        accessScope: 'office_pusat',
        createdAt: daysAgo(15),
      },
      {
        organizationId: org.id,
        fromType: 'agent',
        fromId: agentAdm.id,
        fromLabel: agentAdm.name,
        relationType: 'menggunakan',
        toType: 'knowledge',
        toId: kPrc3.id,
        toLabel: kPrc3.title,
        sourceTitle: 'Standar Notulen DOK-ADM-03',
        sourceRef: 'DOK-ADM-03',
        createdByName: memOwner.fullName,
        verificationStatus: 'verified',
        accessScope: 'office_pusat',
        createdAt: daysAgo(4),
      },
      {
        organizationId: org.id,
        fromType: 'knowledge',
        fromId: kDoc4.id,
        fromLabel: kDoc4.title,
        relationType: 'menjadi sumber bagi',
        toType: 'knowledge',
        toId: kDec2.id,
        toLabel: kDec2.title,
        sourceTitle: 'DOK-HR-01 Pasal 4 & Tata Kelola Agen',
        sourceRef: 'DOK-HR-01',
        createdByName: memOwner.fullName,
        verificationStatus: 'verified',
        accessScope: 'office_pusat',
        createdAt: daysAgo(12),
      },
      {
        organizationId: org.id,
        fromType: 'owner',
        fromId: memOwner.id,
        fromLabel: `Owner · ${memOwner.fullName}`,
        relationType: 'mengesahkan',
        toType: 'knowledge',
        toId: kDec2.id,
        toLabel: kDec2.title,
        sourceTitle: 'Keputusan Pengesahan Owner DEC-002',
        sourceRef: 'DEC-002',
        createdByName: memOwner.fullName,
        verificationStatus: 'verified',
        accessScope: 'office_pusat',
        createdAt: daysAgo(12),
      },
      // AI Proposed relation waiting for Owner review
      {
        organizationId: org.id,
        fromType: 'knowledge',
        fromId: kPrc3.id,
        fromLabel: kPrc3.title,
        relationType: 'mendukung penelusuran',
        toType: 'knowledge',
        toId: kDraft7.id,
        toLabel: kDraft7.title,
        sourceTitle: 'Analisis Agen Proyek dari ISU-104 & DOK-ADM-03',
        sourceRef: 'ISU-104',
        createdByName: 'Agen Proyek (Usulan AI)',
        verificationStatus: 'ai_proposed',
        accessScope: 'office_pusat',
        createdAt: daysAgo(0, 9),
      },
      // Revoked relation kept in history for auditability
      {
        organizationId: org.id,
        fromType: 'agent',
        fromId: agentPrj.id,
        fromLabel: agentPrj.name,
        relationType: 'menggunakan',
        toType: 'knowledge',
        toId: kDoc4.id,
        toLabel: kDoc4.title,
        sourceTitle: 'Usulan lama sebelum pemisahan izin HR',
        sourceRef: 'DOK-HR-01',
        createdByName: memPm.fullName,
        verificationStatus: 'revoked',
        accessScope: 'office_pusat',
        revokedReason:
          'Dicabut karena sumber kebijakan HR dikelola khusus melalui Agen HR atau paket terstruktur berizin.',
        createdAt: daysAgo(16),
        updatedAt: daysAgo(12),
      },
    ]);

    // Seed Structured Agent Packets & Pending Owner Approvals
    const [packet1] = await db
      .insert(agentPackets)
      .values([
        {
          organizationId: org.id,
          fromAgentId: agentPrj.id,
          toAgentId: agentHr.id,
          purpose: 'Konfirmasi batas klasifikasi dokumen HR untuk skema impor PRJ-001',
          summary:
            'Agen Proyek meminta daftar kode kategori dokumen HR yang wajib dikecualikan dari modul sinkronisasi ERP tanpa membuka isi dokumen sensitif.',
          requestDetail:
            'Kirim daftar kode klasifikasi dokumen publik vs terbatas HR (hanya metadata kategori, bukan isi kompensasi).',
          sourcesJson: JSON.stringify([
            { sourceType: 'issue', sourceId: isu101.id, title: isu101.title, code: isu101.code },
            { sourceType: 'document', sourceId: docErpSpec.id, title: docErpSpec.title, code: docErpSpec.code },
          ]),
          permissionScope: 'Metadata kategori dokumen HR saja (tanpa isi sensitif)',
          approvalStatus: 'Menunggu',
          createdAt: daysAgo(0, 6),
        },
        {
          organizationId: org.id,
          fromAgentId: agentAdm.id,
          toAgentId: agentPrj.id,
          purpose: 'Sinkronisasi notulen rapat koordinasi mingguan ke daftar tindak lanjut proyek',
          summary:
            'Mengirim 3 butir tindak lanjut resmi dari notulen NOT-20261211-PRJ agar tertaut ke proyek PRJ-001 dan PRJ-003.',
          requestDetail: 'Tautkan referensi notulen resmi pada ringkasan proyek terkait.',
          sourcesJson: JSON.stringify([
            { sourceType: 'document', sourceId: docNotulenStd.id, title: docNotulenStd.title, code: docNotulenStd.code },
          ]),
          permissionScope: 'Ringkasan tindak lanjut proyek berizin',
          approvalStatus: 'Disetujui',
          reviewedByName: memOwner.fullName,
          reviewedAt: daysAgo(1),
          createdAt: daysAgo(1, 5),
        },
      ])
      .returning();

    const [run1] = await db
      .insert(agentRuns)
      .values([
        {
          organizationId: org.id,
          agentId: agentPrj.id,
          callerMemberId: memPm.id,
          callerName: memPm.fullName,
          prompt: 'Rangkum hambatan utama PRJ-001 dan pelajaran terdahulu yang relevan.',
          responseText:
            'Proyek PRJ-001 (Migrasi Sistem ERP & Ledger Pusat) berstatus Terhambat karena isu kritis ISU-101 terkait sinkronisasi izin dokumen sensitif HR. Berdasarkan LRN-001 (Isolasi Otorisasi Server Sebelum Cache Ringkasan Dokumen) dan DOK-PRJ-02, validasi izin wajib ditegakkan di backend sebelum impor atau indeksasi dijalankan.',
          sourcesJson: JSON.stringify([
            { sourceType: 'document', sourceId: docErpSpec.id, title: docErpSpec.title, code: docErpSpec.code },
            { sourceType: 'knowledge', sourceId: kLrn1.id, title: kLrn1.title, code: kLrn1.code },
            { sourceType: 'issue', sourceId: isu101.id, title: isu101.title, code: isu101.code },
          ]),
          status: 'Selesai',
          createdAt: daysAgo(0, 7),
        },
      ])
      .returning();

    await db.insert(agentApprovals).values([
      {
        organizationId: org.id,
        agentId: agentPrj.id,
        agentRunId: run1.id,
        packetId: packet1.id,
        title: 'Persetujuan Paket Lintas Agen: Agen Proyek → Agen HR (Metadata Kategori HR)',
        actionType: 'Pertukaran Paket Agen',
        summary:
          'Agen Proyek meminta daftar kode kategori dokumen HR dari Agen HR untuk menyelesaikan ISU-101 tanpa mengakses isi dokumen kompensasi.',
        requestedByName: memPm.fullName,
        status: 'Menunggu',
        createdAt: daysAgo(0, 6),
      },
      {
        organizationId: org.id,
        agentId: agentHr.id,
        title: 'Publikasi Pembaruan Klausul Privasi Office AI pada Paket Onboarding v2.2',
        actionType: 'Publikasi Dokumen Kebijakan',
        summary:
          'Agen HR menyiapkan draf pembaruan klausul privasi kerja sesuai DOK-HR-01 untuk disahkan Owner sebelum dibagikan ke seluruh karyawan.',
        requestedByName: memHr.fullName,
        status: 'Menunggu',
        createdAt: daysAgo(0, 14),
      },
    ]);

    // Seed 1 Planned Branch (operasional cabang ditunda, status Direncanakan)
    await db.insert(branches).values({
      organizationId: org.id,
      officeId: hq.id,
      branchCode: 'CAB-SBY-01',
      name: 'Cabang Surabaya',
      city: 'Surabaya',
      country: 'Indonesia',
      picMemberId: memOps.id,
      address: 'Kawasan Bisnis Tunjungan, Surabaya (Tahap survei lokasi)',
      notes: 'Tercatat sebagai rencana ekspansi fase berikutnya; belum memiliki kanal atau operasional aktif.',
      status: 'Direncanakan',
      createdByName: memOwner.fullName,
      createdAt: daysAgo(9),
    });

    // Seed Activity Events
    await db.insert(activityEvents).values([
      {
        organizationId: org.id,
        projectId: prjArchive.id,
        eventType: 'knowledge_draft',
        title: 'Draf pembelajaran baru disiapkan dari ISU-104',
        summary:
          'Sistem menyiapkan draf "Penyeragaman Penomoran Notulen Lintas Divisi" untuk ditinjau dan disahkan Owner.',
        actorName: 'Sistem Office AI',
        sourceType: 'knowledge',
        sourceId: kDraft7.id,
        sourceLabel: 'LRN-DRAFT-07',
        createdAt: daysAgo(0, 11),
      },
      {
        organizationId: org.id,
        projectId: prjErp.id,
        eventType: 'agent_packet',
        title: 'Paket informasi terstruktur diajukan dari Agen Proyek ke Agen HR',
        summary:
          'Permintaan daftar kode kategori dokumen HR untuk mitigasi ISU-101 menunggu persetujuan Owner.',
        actorName: memPm.fullName,
        sourceType: 'agent',
        sourceId: agentPrj.id,
        sourceLabel: 'AGT-PRJ → AGT-HR',
        createdAt: daysAgo(0, 6),
      },
      {
        organizationId: org.id,
        projectId: prjArchive.id,
        eventType: 'project_status',
        title: 'Status PRJ-003 diperbarui menjadi Ditinjau',
        summary: 'Format notulen dan tautan sumber siap diperiksa sebelum dinyatakan selesai.',
        actorName: memAdmin.fullName,
        sourceType: 'project',
        sourceId: prjArchive.id,
        sourceLabel: 'PRJ-003',
        createdAt: daysAgo(0, 5),
      },
      {
        organizationId: org.id,
        projectId: prjErp.id,
        eventType: 'project_status',
        title: 'Status PRJ-001 ditandai Terhambat',
        summary:
          'Menunggu finalisasi skema isolasi dokumen sensitif HR agar tidak terindeks lintas divisi.',
        actorName: memPm.fullName,
        sourceType: 'project',
        sourceId: prjErp.id,
        sourceLabel: 'PRJ-001',
        createdAt: daysAgo(1, 3),
      },
      {
        organizationId: org.id,
        projectId: prjAudit.id,
        eventType: 'knowledge_verified',
        title: 'Versi koreksi v2 LRN-001 disahkan Owner',
        summary:
          'Pembelajaran isolasi otorisasi server diperluas ke seluruh pencarian dan daftar dokumen.',
        actorName: memOwner.fullName,
        sourceType: 'knowledge',
        sourceId: kLrn1.id,
        sourceLabel: 'LRN-001 v2',
        createdAt: daysAgo(6),
      },
      {
        organizationId: org.id,
        projectId: null,
        eventType: 'branch_created',
        title: 'Cabang Surabaya dicatat berstatus Direncanakan',
        summary: 'Data rencana cabang tersimpan pada daftar organisasi tanpa operasional aktif.',
        actorName: memOwner.fullName,
        sourceType: 'branch',
        sourceId: null,
        sourceLabel: 'CAB-SBY-01',
        createdAt: daysAgo(9),
      },
    ]);

    // Seed Audit Events
    await db.insert(auditEvents).values([
      {
        organizationId: org.id,
        category: 'Otorisasi & Izin',
        action: 'Verifikasi Kebijakan Deny-by-Default',
        actorName: memOwner.fullName,
        actorRole: 'Owner',
        targetType: 'Organisasi',
        targetLabel: 'Office Pusat Jakarta',
        detail: 'Seluruh 6 peran dan 3 agen spesialis diverifikasi dengan pemisahan skills vs izin data.',
        createdAt: daysAgo(12),
      },
      {
        organizationId: org.id,
        category: 'Organisasi',
        action: 'Pencatatan Cabang Direncanakan',
        actorName: memOwner.fullName,
        actorRole: 'Owner',
        targetType: 'Cabang',
        targetLabel: 'Cabang Surabaya (CAB-SBY-01)',
        detail: 'Cabang baru dicatat dalam status Direncanakan dengan penanggung jawab Dimas Wijaya.',
        createdAt: daysAgo(9),
      },
      {
        organizationId: org.id,
        category: 'Pengetahuan',
        action: 'Koreksi Versi Catatan Pengetahuan',
        actorName: memOwner.fullName,
        actorRole: 'Owner',
        targetType: 'KnowledgeRecord',
        targetLabel: 'LRN-001 (v1 → v2)',
        detail: 'Versi baru dibuat tanpa menghapus riwayat versi pertama.',
        createdAt: daysAgo(6),
      },
      {
        organizationId: org.id,
        category: 'Proyek',
        action: 'Transisi Status Penting Proyek',
        actorName: memPm.fullName,
        actorRole: 'Manajer Proyek Senior',
        targetType: 'Proyek',
        targetLabel: 'PRJ-001 (Berjalan → Terhambat)',
        detail: 'Alasan hambatan tercatat terkait isolasi izin dokumen HR pada jalur impor ERP.',
        createdAt: daysAgo(1, 3),
      },
    ]);

    // Seed Server Pusat Components (availability, incidents, last checked — no technical secrets)
    await db.insert(serverComponents).values([
      {
        organizationId: org.id,
        name: 'Layanan Aplikasi & API Office Pusat',
        category: 'Inti Aplikasi',
        status: 'Normal',
        availabilityPct: '99.98%',
        summaryNote: 'Semua permintaan terotorisasi berjalan lancar dalam batas target respons.',
        incidentDetail: null,
        impactAction: null,
        lastCheckedAt: new Date(),
      },
      {
        organizationId: org.id,
        name: 'Penyimpanan Data Terkelola (PostgreSQL)',
        category: 'Basis Data',
        status: 'Normal',
        availabilityPct: '99.99%',
        summaryNote: 'Operasi pencatatan proyek, audit, dan metadata pengetahuan berjalan normal.',
        incidentDetail: null,
        impactAction: null,
        lastCheckedAt: new Date(),
      },
      {
        organizationId: org.id,
        name: 'Kanal Pembaruan Realtime & Chat Grup',
        category: 'Realtime',
        status: 'Normal',
        availabilityPct: '99.95%',
        summaryNote: 'Pengiriman aktivitas dashboard, kehadiran Live Office, dan pesan chat aktif.',
        incidentDetail: null,
        impactAction: null,
        lastCheckedAt: new Date(),
      },
      {
        organizationId: org.id,
        name: 'Antrean Indeksasi Dokumen & Analisis',
        category: 'Pekerjaan Latar',
        status: 'Terdegradasi',
        availabilityPct: '98.40%',
        summaryNote: 'Terjadi antrean pemrosesan indeks dokumen sebesar 45 detik akibat unggahan arsip Q4.',
        incidentDetail:
          'Pembaruan indeks pencarian dokumen baru mengalami perlambatan ringan; data yang sudah terverifikasi tetap dapat diakses normal.',
        impactAction:
          'Pekerjaan indeksasi berjalan bertahap di latar belakang. Tidak diperlukan tindakan darurat dari pengguna.',
        lastCheckedAt: new Date(),
      },
      {
        organizationId: org.id,
        name: 'Layanan Agen AI Spesialis',
        category: 'Kecerdasan Buatan',
        status: 'Normal',
        availabilityPct: '99.92%',
        summaryNote: 'Agen HR, Proyek, dan Admin siap melayani permintaan sesuai izin sumber.',
        incidentDetail: null,
        impactAction: null,
        lastCheckedAt: new Date(),
      },
    ]);

    return {
      organizationId: org.id,
      officeId: hq.id,
      ownerMemberId: memOwner.id,
    };
  })();

  try {
    return await seedPromise;
  } finally {
    seedPromise = null;
  }
}
