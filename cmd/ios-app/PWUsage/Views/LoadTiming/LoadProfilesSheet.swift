import PWUsageCore
import SwiftUI
import UIKit

struct LoadProfilesSheet: View {
    @ObservedObject var store: LoadProfileStore
    @Environment(\.dismiss) var dismiss
    @Environment(\.dynamicTypeSize) var dynamicTypeSize

    @State private var jobs = JobEditor()
    @State var isChoosingTemplate = false
    @State var pendingDeletion: LoadProfile?
    var body: some View {
        NavigationStack {
            List {
                Section("Jobs") {
                    ForEach(store.profiles) { profile in
                        profileRow(profile)
                    }
                    .onMove { offsets, destination in
                        store.moveProfiles(fromOffsets: offsets, toOffset: destination)
                    }
                    Button {
                        isChoosingTemplate = true
                    } label: {
                        Label("Add a Job", systemImage: "plus.circle.fill")
                    }
                    .accessibilityHint("Starts from a template such as a car, dishwasher or custom job")
                }

                Section {
                    SmartShiftJobsOfflineNote(store: store)
                    Text("Tap a job to use it in Smart Shift, or tap the pencil to edit its settings.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .navigationTitle("Jobs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    EditButton()
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .navigationDestination(isPresented: $isChoosingTemplate) {
                JobTemplatePicker { template in
                    isChoosingTemplate = false
                    jobs.open(template)
                }
            }
            .sheet(item: $jobs.draft, onDismiss: jobs.editorDismissed, content: editor)
            .confirmationDialog(
                "Delete \(pendingDeletion?.name ?? "this job")?",
                isPresented: Binding(
                    get: { pendingDeletion != nil },
                    set: { if !$0 { pendingDeletion = nil } }
                ),
                titleVisibility: .visible
            ) {
                Button("Delete Job", role: .destructive) {
                    guard let profile = pendingDeletion else { return }
                    do {
                        try store.deleteProfile(id: profile.id)
                        pendingDeletion = nil
                    } catch {
                        jobs.validationMessage = jobs.message(for: error)
                    }
                }
                Button("Cancel", role: .cancel) { pendingDeletion = nil }
            } message: {
                Text("This removes the job for everyone on this home.")
            }
            .jobsErrorAlert(store)
            .alert("Couldn’t update jobs", isPresented: Binding(
                get: { jobs.validationMessage != nil },
                set: { if !$0 { jobs.validationMessage = nil } }
            )) {
                Button("OK", role: .cancel) { jobs.validationMessage = nil }
            } message: {
                Text(jobs.validationMessage ?? "Check the job settings and try again.")
            }
        }
    }

    @ViewBuilder
    func profileRow(_ profile: LoadProfile) -> some View {
        let isSelected = store.selectedProfileID == profile.id
        HStack(alignment: .center, spacing: 8) {
            Button {
                selectAndDismiss(profile)
            } label: {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: JobGlyphs.symbol(for: profile))
                        .foregroundStyle(.tint)
                        .frame(width: 28, height: 28)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(profile.name)
                                .font(.body.weight(.medium))
                                .foregroundStyle(.primary)
                                .fixedSize(horizontal: false, vertical: true)
                            if isSelected {
                                Image(systemName: "checkmark")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.tint)
                                    .accessibilityLabel("Selected")
                            }
                        }
                        Text(JobSummary.profileSummary(profile))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(JobSummary.profileAccessibilitySummary(profile))
            .accessibilityHint("Switch Smart Shift to this job")

            profileRowActions(profile)
        }
        .padding(.vertical, dynamicTypeSize.isAccessibilitySize ? 5 : 1)
    }

    @ViewBuilder
    private func profileRowActions(_ profile: LoadProfile) -> some View {
        Button {
            jobs.open(ProfileDraft(profile: profile))
        } label: {
            Image(systemName: "pencil")
                .frame(minWidth: 36, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        .accessibilityLabel("Edit \(profile.name)")

        Menu {
            Button("Edit") {
                jobs.open(ProfileDraft(profile: profile))
            }
            Button("Duplicate") { jobs.duplicate(profile, in: store) }
                .disabled(jobs.isSaving)
            Button("Delete", role: .destructive) { pendingDeletion = profile }
        } label: {
            Image(systemName: "ellipsis")
                .frame(minWidth: 36, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("More actions for \(profile.name)")
    }

    private func selectAndDismiss(_ profile: LoadProfile) {
        do {
            try store.selectProfile(id: profile.id)
            dismiss()
        } catch {
            jobs.validationMessage = jobs.message(for: error)
        }
    }

    func editor(_ value: ProfileDraft) -> some View {
        ProfileEditorSheet(
            draft: value.applyingCalendarDefault(among: store.profiles),
            isSaving: jobs.isSaving,
            errorMessage: $jobs.editorError,
            onCancel: { jobs.draft = nil },
            onSave: { draft in jobs.save(draft, in: store) }
        )
    }
}
