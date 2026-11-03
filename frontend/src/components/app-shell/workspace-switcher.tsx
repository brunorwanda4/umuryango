"use client";

import {
  BanknoteArrowDownIcon,
  ChevronsUpDownIcon,
  ClipboardListIcon,
  LogOutIcon,
  UsersIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import type { CurrentUser } from "@/hooks/use-current-user";
import { createTranslator } from "@/i18n/translate";
import apiRequest from "@/service/api";
import { SidebarIcon } from "./sidebar-icon";
import { type AppSidebarMode, workspaceLinks } from "./sidebar-utils";

type RecentFamily = {
  id: string;
  name: string;
  slug: string;
  role: string;
};

const menuIcons = {
  account: {
    image: { src: "/images/icons/account.png" },
    line: UsersIcon,
  },
  family: {
    image: { src: "/images/icons/family.png" },
    line: UsersIcon,
  },
  members: {
    image: { src: "/images/icons/members.png" },
    line: ClipboardListIcon,
  },
  createFamily: {
    image: { src: "/images/icons/family.png" },
    line: BanknoteArrowDownIcon,
  },
};

function useRecentFamilies() {
  const [families, setFamilies] = useState<RecentFamily[]>([]);

  useEffect(() => {
    let active = true;

    (async () => {
      const response = await apiRequest<undefined, RecentFamily[]>(
        "get",
        "/families?limit=3",
      );

      if (active && response.ok) {
        setFamilies(response.data ?? []);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  return families;
}

export function WorkspaceSwitcher({
  currentFamilyName,
  currentFamilyHref,
  mode,
  user,
}: {
  currentFamilyName: string;
  currentFamilyHref?: string;
  mode: AppSidebarMode;
  user: CurrentUser | null;
}) {
  const router = useRouter();
  const recentFamilies = useRecentFamilies();
  const t = createTranslator("AppShell.workspaceSwitcher");
  const workspaceTitle =
    mode === "family"
      ? currentFamilyName
      : t((m) => m.AppShell.workspaceSwitcher.personalWorkspace);
  const title = user?.fullName ?? workspaceTitle;
  const description =
    user?.email ??
    (mode === "family"
      ? t((m) => m.AppShell.workspaceSwitcher.familyWorkspace)
      : t((m) => m.AppShell.workspaceSwitcher.yourMoney));

  async function handleLogout() {
    await apiRequest("post", "/auth/logout");
    router.push("/auth/login");
    router.refresh();
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton size="lg" tooltip={title}>
          <Avatar size="sm">
            <AvatarImage
              src={user?.avatarUrl ?? menuIcons.account.image.src}
              alt={title}
            />
            <AvatarFallback name={title} />
          </Avatar>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium">{title}</span>
            <span className="truncate text-muted-foreground text-xs">
              {description}
            </span>
          </span>
          <ChevronsUpDownIcon aria-hidden="true" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start">
        <DropdownMenuLabel>
          {t((m) => m.AppShell.workspaceSwitcher.workspaces)}
        </DropdownMenuLabel>
        <DropdownMenuGroup>
          {currentFamilyHref ? (
            <DropdownMenuItem asChild>
              <Link href={currentFamilyHref}>
                <SidebarIcon icon={menuIcons.family} className="size-4" />
                {currentFamilyName}
              </Link>
            </DropdownMenuItem>
          ) : null}
          {workspaceLinks.map((link) => (
            <DropdownMenuItem key={link.href} asChild>
              <Link href={link.href}>
                <SidebarIcon icon={link.icon} className="size-4" />
                {link.title}
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {recentFamilies.length ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              {t((m) => m.AppShell.workspaceSwitcher.recentFamilies)}
            </DropdownMenuLabel>
            <DropdownMenuGroup>
              {recentFamilies.map((family) => (
                <DropdownMenuItem key={family.id} asChild>
                  <Link href={`/family/${encodeURIComponent(family.slug)}`}>
                    <SidebarIcon icon={menuIcons.family} className="size-4" />
                    {family.name}
                  </Link>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem asChild>
            <Link href="/family">
              <SidebarIcon icon={menuIcons.members} className="size-4" />
              {t((m) => m.AppShell.workspaceSwitcher.manageFamilyAccess)}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href="/family/new">
              <SidebarIcon icon={menuIcons.createFamily} className="size-4" />
              {t((m) => m.AppShell.workspaceSwitcher.createFamily)}
            </Link>
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={handleLogout}>
          <LogOutIcon aria-hidden="true" />
          {t((m) => m.AppShell.workspaceSwitcher.logOut)}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
