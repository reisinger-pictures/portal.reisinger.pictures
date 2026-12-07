<?php

namespace App\Http\Controllers;

use App\Enums\UserRole;
use App\Mail\CustomMail;
use App\Mail\RatingFinishedMail;
use App\Mail\TestMail;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\User;
use App\Support\BrandRegistry;
use App\Support\GalleryGroupSubtree;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Mail;

class MailController extends Controller
{
    // Semi-automatischer Versand (Admin)
    public function sendCustom(Request $request, $galleryId)
    {
        $request->validate(['subject' => 'required|string', 'body' => 'required|string']);
        $gallery = Gallery::with('galleryGroup')->findOrFail($galleryId);
        if (! BrandRegistry::galleryTreeMatchesCurrent($gallery)) {
            return response()->json(['error' => 'Galerie nicht gefunden.'], 404);
        }

        // Authorization: only users who may manage this gallery can send a custom email for it.
        if (Gate::denies('manage', $gallery)) {
            return response()->json(['error' => 'Keine Berechtigung, diese Galerie zu verwalten.'], 403);
        }

        // The recipients are the subscribers of this gallery. The subscription
        // lives in its own table (D-45 in
        // features/infrastructure/02-email-system.md, AD-9); the row in
        // `user_galleries` carries the client grant and is not read here.
        $userIds = DB::table('gallery_notification_subscriptions')->where('gallery_id', $gallery->id)->pluck('user_id')->toArray();
        $groupIds = [];
        $currentGroup = $gallery->galleryGroup;
        // AUTH-5: cycle-safe and depth-bounded ancestor walk.
        $visitedGroupIds = [];
        $depth = 0;
        while ($currentGroup) {
            $groupKey = (string) $currentGroup->getKey();
            if ($groupKey === '' || isset($visitedGroupIds[$groupKey]) || $depth++ > GalleryGroupSubtree::MAX_DEPTH) {
                break;
            }
            $visitedGroupIds[$groupKey] = true;

            $groupIds[] = $currentGroup->id;
            $currentGroup = GalleryGroup::find($currentGroup->parent_id);
        }
        if (! empty($groupIds)) {
            // The group subscription lives in its own table (D-46 in
            // features/infrastructure/02-email-system.md, AD-10). The row in
            // `user_gallery_groups` carries the client group grant and is not
            // read here.
            $groupUserIds = DB::table('group_notification_subscriptions')->whereIn('gallery_group_id', $groupIds)->pluck('user_id')->toArray();
            $userIds = array_merge($userIds, $groupUserIds);
        }
        $userIds = array_unique($userIds);

        if (empty($userIds)) {
            return response()->json(['message' => 'Keine berechtigten User für diese Galerie gefunden.'], 404);
        }

        $users = User::whereIn('id', $userIds)->whereNotNull('email')->get();
        // Strikte Prüfung: Hat der abonnierte User auch wirklich noch das Recht, diese Galerie zu sehen?
        $validUsers = $users->filter(fn ($u) => $u->canAccessGallery($gallery->id));
        $count = 0;

        foreach ($validUsers as $user) {
            $link = BrandRegistry::frontendUrl().'/'.$gallery->full_path;
            $subject = str_replace(['{user_name}', '{gallery_name}'], [$user->name, $gallery->name], $request->subject);
            $body = str_replace(['{user_name}', '{gallery_name}', '{link}'], [$user->name, $gallery->name, $link], $request->body);

            Mail::to($user->email)->queue(new CustomMail($subject, $body));
            $count++;
        }

        return response()->json(['success' => true, 'notified_count' => $count]);
    }

    // Super-Admin SMTP-Verbindungstest: sendet eine Test-Mail an die eigene (eingeloggte) Adresse.
    public function sendTest(Request $request)
    {
        $user = auth('api')->user();
        if (! $user || ! $user->email) {
            return response()->json(['error' => 'Unauthenticated'], 401);
        }

        Mail::to($user->email)->queue(new TestMail($user->email));

        return response()->json(['success' => true, 'sent_to' => $user->email]);
    }

    // Kunde meldet "Ich bin fertig"
    public function finishRating(Request $request, $galleryId)
    {
        $gallery = Gallery::findOrFail($galleryId);
        $user = auth('api')->user();
        if (! $user) {
            return response()->json(['error' => 'Unauthenticated'], 401);
        }
        if (! BrandRegistry::galleryTreeMatchesCurrent($gallery)) {
            return response()->json(['error' => 'Galerie nicht gefunden.'], 404);
        }

        // IDOR guard: only users who can access the gallery may trigger the rating-finished notification.
        if (! $user->canAccessGallery($gallery->id)) {
            return response()->json(['error' => 'Forbidden'], 403);
        }

        // Strikte Logik: Wir informieren NUR Fotografen/Admins, die explizit dieser Galerie
        // zugewiesen sind UND diese Galerie abonniert haben.
        // Die Zuweisung ist der Grant-Pivot `user_galleries`, das Abonnement die eigene
        // Tabelle `gallery_notification_subscriptions` (D-45 in
        // features/infrastructure/02-email-system.md).
        $notifiedUsers = User::whereHas('roles', function ($q) {
            $q->whereIn('name', [UserRole::PHOTOGRAPHER->value, UserRole::ADMIN->value]);
        })
            ->whereHas('galleries', function ($q) use ($gallery) {
                $q->where('galleries.id', $gallery->id);
            })
            ->whereHas('galleryNotificationSubscriptions', function ($q) use ($gallery) {
                $q->where('gallery_id', $gallery->id);
            })
            ->get();

        foreach ($notifiedUsers as $notifiedUser) {
            Mail::to($notifiedUser->email)->queue(new RatingFinishedMail($notifiedUser->name, $user->name, $user->email, $gallery->name));
        }

        return response()->json(['success' => true]);
    }
}
