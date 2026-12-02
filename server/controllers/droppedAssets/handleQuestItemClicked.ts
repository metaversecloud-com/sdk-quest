import { Request, Response } from "express";
import { KeyAssetDataObjectType, WorldDataObjectType } from "../../types/DataObjectTypes.js";
import {
  DroppedAsset,
  Visitor,
  addNewRowToGoogleSheets,
  errorHandler,
  getBaseURL,
  getCredentials,
  getDifferenceInDays,
  getKeyAsset,
  getRandomCoordinates,
  getVisitor,
  getWorldDetails,
  awardBadge,
  getBadges,
  removeQuestItems,
} from "../../utils/index.js";
import { AxiosError } from "axios";
import { AnalyticType, DroppedAssetClickType, VisitorInterface } from "@rtsdk/topia";

export const handleQuestItemClicked = async (req: Request, res: Response) => {
  try {
    const credentials = getCredentials(req.query);
    const { assetId, displayName, identityId, profileId, urlSlug, visitorId } = credentials;
    const sceneDropId = credentials.sceneDropId || assetId;

    const now = new Date();
    const localDateString = now.toLocaleDateString();
    const currentDate = new Date(localDateString);
    currentDate.setHours(0, 0, 0, 0);

    const analytics: AnalyticType[] = [],
      promises = [];

    const { dataObject: worldDataObject, world } = await getWorldDetails(credentials, true);

    const worldCfg = (worldDataObject as WorldDataObjectType) || {};
    const keyAssetId = worldCfg.keyAssetId;
    // `numberAllowedToCollect` lives on the key asset now; the world's
    // legacy value is the pre-migration fallback. Resolved after the
    // key-asset-missing check so we don't spin up a fetch when the asset
    // isn't there any more.
    let numberAllowedToCollect: number | undefined;

    // If the Quest key asset has been manually deleted, any orphaned quest
    // items for THIS instance (scoped by sceneDropId in removeQuestItems)
    // should be cleaned up on the first click. Subsequent clicks are
    // impossible — the items are gone — so this path is naturally idempotent.
    let keyAssetMissing = false;
    if (keyAssetId) {
      try {
        await DroppedAsset.get(keyAssetId, urlSlug, {
          credentials: { ...credentials, assetId: keyAssetId },
        });
      } catch {
        keyAssetMissing = true;
      }
    } else {
      keyAssetMissing = true;
    }

    if (keyAssetMissing) {
      const visitor = (await Visitor.get(visitorId, urlSlug, { credentials })) as VisitorInterface;

      const test = await removeQuestItems(credentials).catch((error) =>
        errorHandler({
          error,
          functionName: "handleQuestItemClicked",
          message: "Error removing orphaned quest items after key asset deletion",
        }),
      );

      return res.json({ wasQuestRemoved: true, isAdmin: visitor.isAdmin });
    }

    const questItem = await DroppedAsset.get(assetId, urlSlug, { credentials });

    // Debounce rapid repeat clicks on the same quest item.
    const CLICK_COOLDOWN_MS = 3000;
    const nowMs = now.valueOf();
    const questItemData = ((questItem.dataObject as
      | { lastProcessedAt?: number; questItemImage?: string }
      | null
      | undefined) ?? {}) as {
      lastProcessedAt?: number;
      questItemImage?: string;
    };

    let isDuplicateClick = nowMs - (questItemData.lastProcessedAt ?? 0) < CLICK_COOLDOWN_MS;
    if (!isDuplicateClick) {
      const claimLockId = `questItem-click-${assetId}-${Math.floor(nowMs / CLICK_COOLDOWN_MS)}`;
      try {
        await questItem.setDataObject(
          { ...questItemData, lastProcessedAt: nowMs },
          { lock: { lockId: claimLockId, releaseLock: true } },
        );
      } catch {
        isDuplicateClick = true;
      }
    }

    const { visitor, visitorProgress, visitorInventory } = await getVisitor(credentials, keyAssetId);

    // Resolve config from the key asset (new home). Falls back to the
    // world's legacy value when the key asset hasn't been seeded yet.
    const keyAssetForConfig = await getKeyAsset(credentials, keyAssetId, worldCfg);
    const keyData = (keyAssetForConfig.dataObject as KeyAssetDataObjectType) || {};
    numberAllowedToCollect = keyData.numberAllowedToCollect ?? worldCfg.numberAllowedToCollect;
    if (typeof numberAllowedToCollect === "string") numberAllowedToCollect = parseInt(numberAllowedToCollect);
    if (numberAllowedToCollect === undefined) numberAllowedToCollect = 5;

    let { currentStreak, lastCollectedDate, longestStreak, totalCollected, totalCollectedToday } = visitorProgress;

    const badges = await getBadges(credentials);

    // Award First Find badge if visitor collected their first quest item
    if (totalCollected === 0 || !visitorInventory["First Find"]) {
      promises.push(
        awardBadge({ credentials, visitor, visitorInventory, badgeName: "First Find" }).catch((error) =>
          errorHandler({
            error,
            functionName: "handleQuestItemClicked",
            message: "Error awarding First Find badge",
          }),
        ),
      );
    }

    const differenceInDays = getDifferenceInDays(currentDate, new Date(lastCollectedDate));
    const hasCollectedToday = differenceInDays === 0;

    if (!hasCollectedToday) analytics.push({ analyticName: "starts", profileId, urlSlug, uniqueKey: profileId });

    if (isDuplicateClick) {
      return res.json({
        totalCollectedToday,
        wasItemAlreadyFound: true,
        numberAllowedToCollect,
        questDetails: worldDataObject,
        badges,
        visitorInventory,
      });
    }

    if (hasCollectedToday && totalCollectedToday >= numberAllowedToCollect) {
      return res.json({
        addedClick: false,
        numberAllowedToCollect,
        questDetails: worldDataObject,
        badges,
        visitorInventory,
      });
    } else {
      analytics.push({ analyticName: "itemsCollected", profileId, urlSlug, uniqueKey: profileId });

      // Move the quest item to a new random location
      const position = getRandomCoordinates(world.width, world.height);
      promises.push(
        questItem.updatePosition(position.x, position.y).catch((error: AxiosError) =>
          errorHandler({
            error,
            functionName: "handleQuestItemClicked",
            message: "Error updating quest item position",
          }),
        ),
      );
      promises.push(
        questItem
          .updateClickType({
            clickType: DroppedAssetClickType.LINK,
            clickableLinkTitle: "Quest",
            isOpenLinkInDrawer: true,
            clickableLink: getBaseURL(req) + "/quest-item-clicked/" + `?lastMoved=${new Date().valueOf()}`,
          })
          .catch((error: AxiosError) =>
            errorHandler({
              error,
              functionName: "handleQuestItemClicked",
              message: "Error updating quest item click type",
            }),
          ),
      );

      promises.push(
        world
          .triggerParticle({ position: questItem.position, name: "lightBlueSmoke_puff" })
          .catch((error: AxiosError) =>
            errorHandler({
              error,
              functionName: "handleQuestItemClicked",
              message: "Error triggering particle effects",
            }),
          ),
      );

      totalCollected = totalCollected + 1;

      // Award Quest Veteran badges if visitor collected [x] quest items
      let veteranBadgeName;
      if (totalCollected === 25) veteranBadgeName = "Quest Veteran - Bronze";
      else if (totalCollected === 50) veteranBadgeName = "Quest Veteran - Silver";
      else if (totalCollected === 75) veteranBadgeName = "Quest Veteran - Gold";
      else if (totalCollected === 100) veteranBadgeName = "Quest Veteran - Diamond";
      if (veteranBadgeName) {
        promises.push(
          awardBadge({ credentials, visitor, visitorInventory, badgeName: veteranBadgeName }).catch((error) =>
            errorHandler({
              error,
              functionName: "handleQuestItemClicked",
              message: `Error awarding ${veteranBadgeName} badge`,
            }),
          ),
        );
      }

      if (!hasCollectedToday) {
        totalCollectedToday = 1;
        if (differenceInDays === 1) {
          currentStreak = currentStreak + 1;

          // Award Streak badges if visitor collected their item for 3 or 5 days in a row
          if (currentStreak === 3) {
            promises.push(
              awardBadge({ credentials, visitor, visitorInventory, badgeName: "3-Day Streak" }).catch((error) =>
                errorHandler({
                  error,
                  functionName: "handleQuestItemClicked",
                  message: "Error awarding 3-Day Streak badge",
                }),
              ),
            );
          } else if (currentStreak === 5) {
            promises.push(
              awardBadge({ credentials, visitor, visitorInventory, badgeName: "5-Day Streak" }).catch((error) =>
                errorHandler({
                  error,
                  functionName: "handleQuestItemClicked",
                  message: "Error awarding 5-Day Streak badge",
                }),
              ),
            );
          }
        }
      } else {
        totalCollectedToday = totalCollectedToday + 1;
      }

      if (currentStreak > longestStreak) longestStreak = currentStreak;

      if (totalCollectedToday === numberAllowedToCollect) {
        promises.push(
          visitor.triggerParticle({ duration: 60, name: "redPinkHeart_float" }).catch((error: AxiosError) =>
            errorHandler({
              error,
              functionName: "handleQuestItemClicked",
              message: "Error triggering particle effects",
            }),
          ),
        );

        analytics.push({ analyticName: "completions", profileId, urlSlug, uniqueKey: profileId });
        promises.push(
          addNewRowToGoogleSheets([
            {
              identityId,
              displayName,
              event: "completions",
              urlSlug,
            },
          ]),
        );

        // Award Inventory Pro badge if visitor has collected all allowed quest items for the day
        promises.push(
          awardBadge({ credentials, visitor, visitorInventory, badgeName: "Inventory Pro" }).catch((error) =>
            errorHandler({
              error,
              functionName: "handleQuestItemClicked",
              message: "Error awarding Inventory Pro badge",
            }),
          ),
        );
      }

      promises.push(
        visitor.updateDataObject(
          {
            [`${urlSlug}-${sceneDropId}`]: {
              currentStreak,
              lastCollectedDate: currentDate,
              longestStreak,
              totalCollected,
              totalCollectedToday,
            },
          },
          {},
        ),
      );

      if (totalCollected % 50 === 0) {
        analytics.push({ analyticName: `itemsCollected${totalCollected}`, profileId, uniqueKey: profileId, urlSlug });

        const name = process.env.EMOTE_NAME || "quest_1";
        try {
          const grantExpressionResult = await visitor.grantExpression({ name });

          let title = "🔎 New Emote Unlocked",
            text = "Congrats! Your detective skills paid off.";
          // @ts-ignore
          if (grantExpressionResult.data?.statusCode === 200 || grantExpressionResult.status === 200) {
            promises.push(
              visitor.triggerParticle({ name: "firework2_gold" }).catch((error: AxiosError) =>
                errorHandler({
                  error,
                  functionName: "handleQuestItemClicked",
                  message: "Error triggering particle effects",
                }),
              ),
            );

            analytics.push({ analyticName: `${name}-emoteUnlocked`, profileId, urlSlug, uniqueKey: urlSlug });
            // @ts-ignore
          } else if (grantExpressionResult.data?.statusCode === 409 || grantExpressionResult.status === 409) {
            title = `Congrats! You collected ${totalCollected} quest items`;
            text = "Keep up the solid detective work 🔎";
          }

          promises.push(
            visitor
              .fireToast({
                groupId: "QuestExpression",
                title,
                text,
              })
              .catch((error: AxiosError) =>
                errorHandler({
                  error,
                  functionName: "handleQuestItemClicked",
                  message: "Error firing toast",
                }),
              ),
          );
        } catch (error: any) {
          // 401 "Key does not have permission to grant expressions.": the key isn't set up for emotes
          // in this ecosystem. The item was still collected, so this isn't an app failure.
          if (error?.status === 401) {
            console.info(JSON.stringify({ level: "info", event: "expression_not_permitted", expressionName: name }));
          } else {
            errorHandler({
              error,
              functionName: "handleQuestItemClicked",
              message: "Error granting expression",
            });
          }
        }
      }

      const results = await Promise.allSettled(promises);
      results.forEach((result) => {
        if (result.status === "rejected")
          errorHandler({ error: result.reason, functionName: "handleQuestItemClicked", message: "Error in side effect" });
      });

      await getKeyAsset(credentials, keyAssetId)
        .then((keyAsset) =>
          keyAsset.updateDataObject(
            {
              [`leaderboard.${profileId}`]: `${displayName}|${totalCollected}|${longestStreak}`,
            },
            { analytics },
          ),
        )
        .catch((error: AxiosError) =>
          errorHandler({
            error,
            functionName: "handleQuestItemClicked",
            message: "Error updating leaderboard data object",
          }),
        );

      const { visitorInventory: updatedInventory } = await getVisitor(credentials, keyAssetId);

      return res.json({
        addedClick: true,
        numberAllowedToCollect,
        totalCollectedToday,
        questDetails: worldDataObject,
        badges,
        visitorInventory: updatedInventory,
      });
    }
  } catch (error) {
    return errorHandler({
      error,
      functionName: "handleQuestItemClicked",
      message: "Error updating dropped asset update position, click type, and world/visitor data object",
      req,
      res,
    });
  }
};
